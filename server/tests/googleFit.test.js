const mockAggregate = jest.fn();
jest.mock("googleapis", () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} } },
    fitness: () => ({ users: { dataset: { aggregate: (...a) => mockAggregate(...a) } } }),
  },
}));
const User = require("../models/User.model");
const HealthMetric = require("../models/HealthMetric.model");
const { syncData } = require("../controllers/googlefit.controller");

const BUCKET = "1798675200000";
const reply = (values, extra = {}) => ({
  data: { bucket: [{ startTimeMillis: BUCKET, dataset: [{ point: [{ startTimeNanos: "1", value: values, ...extra }] }] }] },
});
const empty = { data: { bucket: [{ startTimeMillis: BUCKET, dataset: [{ point: [] }] }] } };

const sync = async () => {
  let status = 200, body;
  const res = { status: (s) => ((status = s), res), json: (b) => ((body = b), res) };
  await syncData({ user: { _id: "u1" } }, res);
  return { status, body };
};
let saved;
beforeEach(() => {
  saved = {};
  for (const m of ["log", "error"]) jest.spyOn(console, m).mockImplementation(() => {});
  jest.spyOn(User, "findById").mockResolvedValue({
    googleFitConnected: true, googleFitTokens: { refreshToken: "old" },
  });
  jest.spyOn(User, "updateOne").mockResolvedValue({});
  jest.spyOn(HealthMetric, "deleteMany").mockResolvedValue({});
  jest.spyOn(HealthMetric, "findOneAndUpdate").mockImplementation(async (key, doc) => {
    saved[key.metricType] = { ...key, ...doc };
  });
});
afterEach(() => { jest.restoreAllMocks(); mockAggregate.mockReset(); });

test("an expired connection asks to reconnect and saves nothing", async () => {
  mockAggregate.mockRejectedValue(new Error("invalid_grant"));
  const { status, body } = await sync();
  expect(status).toBe(409);
  expect(body).toMatchObject({ success: false, needsReconnect: true });
  expect(saved).toEqual({});
  expect(mockAggregate).toHaveBeenCalledTimes(1);
  expect(User.updateOne).toHaveBeenCalledWith(
    { _id: "u1", "googleFitTokens.refreshToken": "old" },
    { $set: { googleFitConnected: false }, $unset: { googleFitTokens: 1 } },
  );
});

test("an empty account says there were no readings, and nothing is deleted", async () => {
  mockAggregate.mockResolvedValue(empty);
  const { status, body } = await sync();
  expect(status).toBe(200);
  expect(body.message).toMatch(/no readings/);
  expect(saved).toEqual({});
  expect(HealthMetric.deleteMany).not.toHaveBeenCalled();
});

test("one refused reading does not stop the others", async () => {
  mockAggregate.mockImplementation(async ({ requestBody }) => {
    const type = requestBody.aggregateBy[0].dataTypeName;
    if (type.includes("distance")) throw new Error("Cannot read data of type");
    return type.includes("step") ? reply([{ intVal: 500 }]) : empty;
  });
  const { body } = await sync();
  expect(body.data).toMatchObject({ total: 1, failed: ["distance"] });
  expect(saved.steps).toMatchObject({ value: 500, timestamp: new Date(+BUCKET) });
});

test("a reading that fails halfway keeps its old rows, and other sources are never matched", async () => {
  mockAggregate.mockImplementation(async ({ requestBody }) => {
    const type = requestBody.aggregateBy[0].dataTypeName;
    if (type.includes("step")) return { data: { bucket: [...reply([{ intVal: 1 }]).data.bucket, ...reply([{ intVal: 2 }]).data.bucket] } };
    return type.includes("weight") ? reply([{ fpVal: 70 }]) : empty;
  });
  let stepWrites = 0;
  HealthMetric.findOneAndUpdate.mockImplementation(async (key) => {
    expect(key.source).toBe("google_fit");
    if (key.metricType === "steps" && ++stepWrites === 2) throw new Error("write failed");
  });
  expect((await sync()).body.data.failed).toEqual(["steps"]);
  expect(HealthMetric.deleteMany.mock.calls.map(([q]) => q.metricType)).toEqual(["weight"]);
});

test("everything refused is a failure, not a sync", async () => {
  mockAggregate.mockRejectedValue(new Error("API disabled"));
  expect((await sync()).status).toBe(500);
});

test("blood pressure, glucose and sleep are read the way Google sends them", async () => {
  const HOUR = 3600e9;
  mockAggregate.mockImplementation(async ({ requestBody }) => {
    const type = requestBody.aggregateBy[0].dataTypeName;
    if (type.includes("pressure")) return reply([120, 130, 110, 80, 85, 75].map((fpVal) => ({ fpVal })));
    if (type.includes("glucose")) return reply([{ fpVal: 5.5 }]);
    if (type.includes("sleep")) {
      const seg = (stage, from, to) => ({ value: [{ intVal: stage }], startTimeNanos: `${from * HOUR}`, endTimeNanos: `${to * HOUR}` });
      return { data: { bucket: [{ startTimeMillis: BUCKET, dataset: [{ point: [seg(4, 0, 6), seg(1, 6, 7), seg(6, 7, 8)] }] }] } };
    }
    return empty;
  });
  await sync();
  expect(saved.bloodPressure.value).toEqual({ systolic: 120, diastolic: 80 });
  expect(saved.bloodGlucose.value).toBe("99.0");
  expect(saved.sleep.value).toBe(7);
});
