jest.mock("../utils/providerAccess", () => ({ providerHasPatient: jest.fn() }));
const { providerHasPatient } = require("../utils/providerAccess");
const Medication = require("../models/Medication.model");
const { getMedications, getAdherenceStats } = require("../controllers/medication.controller");

const OWNER = "patient-b";
const run = async (handler, role, id, linked = false) => {
  providerHasPatient.mockResolvedValue(linked);
  const rows = Object.assign(Promise.resolve([]), {
    populate: () => ({ sort: async () => [] }),
  });
  const find = jest.spyOn(Medication, "find").mockReturnValue(rows);
  let status = 200;
  const res = { status: (s) => ((status = s), res), json: () => res };
  await handler({ user: { _id: id, role }, params: { userId: OWNER }, query: {} }, res);
  const read = find.mock.calls.length > 0;
  find.mockRestore();
  return { status, read };
};

describe.each([
  ["medicine list", getMedications],
  ["adherence stats", getAdherenceStats],
])("%s", (_, handler) => {
  test("another patient is refused", async () => {
    expect(await run(handler, "patient", "patient-a")).toEqual({ status: 403, read: false });
  });
  test("the patient can read their own", async () => {
    expect(await run(handler, "patient", OWNER)).toEqual({ status: 200, read: true });
  });
  test("a provider needs an appointment with the patient", async () => {
    expect(await run(handler, "provider", "doc", false)).toEqual({ status: 403, read: false });
    expect(await run(handler, "provider", "doc", true)).toEqual({ status: 200, read: true });
  });
  test("an admin keeps access", async () => {
    expect(await run(handler, "admin", "admin")).toEqual({ status: 200, read: true });
  });
});
