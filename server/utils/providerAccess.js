const Appointment = require("../models/Appointment.model");
const mongoose = require("mongoose");

/**
 * Returns true if the provider has at least one non-cancelled appointment
 * with the given patient, false otherwise.
 */
const providerHasPatient = async (providerId, patientId) => {
  const exists = await Appointment.exists({
    providerId: new mongoose.Types.ObjectId(providerId),
    patientId: new mongoose.Types.ObjectId(patientId),
    status: { $ne: "cancelled" },
  });
  return !!exists;
};

/**
 * From a list of patient IDs, returns only those the provider has access to.
 */
const filterAllowedPatients = async (providerId, patientIds) => {
  const appointments = await Appointment.find({
    providerId: new mongoose.Types.ObjectId(providerId),
    patientId: { $in: patientIds.map((id) => new mongoose.Types.ObjectId(id)) },
    status: { $ne: "cancelled" },
  }).distinct("patientId");

  const allowed = new Set(appointments.map((id) => id.toString()));
  return patientIds.filter((id) => allowed.has(id.toString()));
};

/**
 * True for the patient themselves and for a provider linked to them.
 * Admins are not covered here: each caller decides whether admins are allowed.
 */
const isOwnerOrLinkedProvider = async (user, patientId) => {
  if (user._id.toString() === patientId.toString()) return true;
  return user.role === "provider" && providerHasPatient(user._id, patientId);
};

/**
 * Ids of the people a user shares a non-cancelled appointment with:
 * a patient's providers, or a provider's patients.
 */
const getLinkedUserIds = async (userId, role) => {
  const [mine, theirs] =
    role === "provider" ? ["providerId", "patientId"] : ["patientId", "providerId"];
  const ids = await Appointment.distinct(theirs, {
    [mine]: new mongoose.Types.ObjectId(userId),
    status: { $ne: "cancelled" },
  });
  return ids.map((id) => id.toString());
};

module.exports = {
  providerHasPatient,
  filterAllowedPatients,
  isOwnerOrLinkedProvider,
  getLinkedUserIds,
};
