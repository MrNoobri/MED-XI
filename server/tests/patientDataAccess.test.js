jest.mock("../models/Appointment.model", () => ({ exists: jest.fn(), distinct: jest.fn() }));
jest.mock("../controllers/gamification.controller", () => ({ awardXP: jest.fn(), checkAchievements: jest.fn() }));
const Appointment = require("../models/Appointment.model");
const HealthMetric = require("../models/HealthMetric.model");
const Medication = require("../models/Medication.model");
const Alert = require("../models/Alert.model");
const health = require("../controllers/healthMetrics.controller");
const medication = require("../controllers/medication.controller");
const alert = require("../controllers/alert.controller");
const exporter = require("../controllers/export.controller");
const { createAppointment, updateAppointment } = require("../controllers/appointment.controller");

const PATIENT = "a".repeat(24);
const OTHER = "b".repeat(24);
const DOCTOR = "c".repeat(24);

const call = async (handler, role, id, linked, req = {}) => {
  Appointment.exists.mockResolvedValue(linked ? { _id: 1 } : null);
  let status = 200;
  const res = { status: (s) => ((status = s), res), json: () => res };
  await handler({ user: { _id: id, role }, params: {}, query: {}, body: {}, ...req }, res);
  return status;
};

beforeEach(() => {
  // Stop right after the access check: reaching the database gives a 500
  jest.spyOn(console, "error").mockImplementation(() => {});
  const stop = () => {
    throw new Error("reached the database");
  };
  for (const [model, method] of [
    [HealthMetric, "aggregate"],
    [HealthMetric, "find"],
    [HealthMetric, "create"],
    [HealthMetric, "getMetricStats"],
    [Medication, "create"],
  ]) {
    if (model[method]) jest.spyOn(model, method).mockImplementation(stop);
  }
  const record = { userId: PATIENT, save: stop, deleteOne: stop };
  for (const model of [HealthMetric, Medication, Alert]) {
    jest.spyOn(model, "findById").mockResolvedValue(record);
  }
});
afterEach(() => jest.restoreAllMocks());

const params = { params: { userId: PATIENT, id: "x" } };
const cases = [
  ["reading stats", health.getMetricStats, params],
  ["daily totals", health.getDailyTotals, params],
  ["delete a reading", health.deleteMetric, params],
  ["edit a medicine", medication.updateMedication, params],
  ["stop a medicine", medication.deleteMedication, params],
  ["delete a medicine", medication.hardDeleteMedication, params],
  ["mark an alert read", alert.markAsRead, params],
  ["acknowledge an alert", alert.acknowledgeAlert, params],
];
const doctorOnly = [
  ["add a reading", health.createMetric, { body: { userId: PATIENT } }],
  ["add a medicine", medication.createMedication, { body: { userId: PATIENT, name: "M", dosage: "1", frequency: "once_daily" } }],
  ["export CSV", exporter.exportCSV, { query: { userId: PATIENT } }],
  ["export PDF", exporter.exportPDF, { query: { userId: PATIENT } }],
  ["book a visit", createAppointment, { body: { patientId: PATIENT } }],
];

test.each(cases)("%s: refuses another patient, allows the owner", async (_, handler, req) => {
  expect(await call(handler, "patient", OTHER, false, req)).toBe(403);
  expect(await call(handler, "patient", PATIENT, false, req)).not.toBe(403);
});

test.each([...cases, ...doctorOnly])("%s: a doctor needs an appointment", async (_, handler, req) => {
  if (handler === createAppointment) {
    jest.spyOn(require("../models/User.model"), "findOne").mockResolvedValue(null);
  }
  expect(await call(handler, "provider", DOCTOR, false, req)).toBe(403);
  expect(await call(handler, "provider", DOCTOR, true, req)).not.toBe(403);
});

test("a critical alert goes only to the patient and their doctors", async () => {
  Appointment.distinct.mockResolvedValue([DOCTOR]);
  HealthMetric.create.mockResolvedValue({
    _id: "m", userId: PATIENT, metricType: "heartRate", value: 190, unit: "bpm",
  });
  jest.spyOn(Alert, "create").mockResolvedValue({ _id: "al" });
  const emit = jest.fn();
  const io = { to: jest.fn(() => ({ emit })), emit: jest.fn() };
  await call(health.createMetric, "patient", PATIENT, false, {
    body: { metricType: "heartRate", value: 190, unit: "bpm" },
    app: { get: () => io },
  });
  expect(io.emit).not.toHaveBeenCalled();
  expect(io.to).toHaveBeenCalledWith([`user:${PATIENT}`, `user:${DOCTOR}`]);
  expect(emit).toHaveBeenCalledWith("critical-alert", expect.anything());
});

test("a doctor cannot reopen a cancelled visit to get access back", async () => {
  const visit = { providerId: DOCTOR, status: "cancelled", save: jest.fn() };
  Appointment.findById = jest.fn().mockResolvedValue(visit);
  expect(await call(updateAppointment, "provider", DOCTOR, false, { body: { status: "scheduled" } })).toBe(400);
  expect(visit.save).not.toHaveBeenCalled();
});
