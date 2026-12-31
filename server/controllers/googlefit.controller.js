const { google } = require("googleapis");
const User = require("../models/User.model");
const HealthMetric = require("../models/HealthMetric.model");

// Check if Google Fit credentials are configured
if (
  !process.env.GOOGLE_FIT_CLIENT_ID ||
  !process.env.GOOGLE_FIT_CLIENT_SECRET
) {
  console.warn(
    "⚠️ Google Fit API credentials not configured. Please add GOOGLE_FIT_CLIENT_ID and GOOGLE_FIT_CLIENT_SECRET to .env file",
  );
}

// Google Fit OAuth2 Client Setup
const oauth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_FIT_CLIENT_ID,
  process.env.GOOGLE_FIT_CLIENT_SECRET,
  process.env.GOOGLE_FIT_REDIRECT_URI ||
    "http://localhost:5000/api/googlefit/callback",
);

// Scopes for Google Fit
const SCOPES = [
  "https://www.googleapis.com/auth/fitness.activity.read",
  "https://www.googleapis.com/auth/fitness.heart_rate.read",
  "https://www.googleapis.com/auth/fitness.blood_pressure.read",
  "https://www.googleapis.com/auth/fitness.blood_glucose.read",
  "https://www.googleapis.com/auth/fitness.oxygen_saturation.read",
  "https://www.googleapis.com/auth/fitness.body.read",
  "https://www.googleapis.com/auth/fitness.sleep.read",
  // Google only lets apps read distance with the location permission
  "https://www.googleapis.com/auth/fitness.location.read",
];

/**
 * Get Google Fit OAuth URL
 * Frontend calls this to redirect user to Google consent screen
 */
const getAuthUrl = async (req, res) => {
  try {
    // Check if credentials are configured
    if (
      !process.env.GOOGLE_FIT_CLIENT_ID ||
      !process.env.GOOGLE_FIT_CLIENT_SECRET
    ) {
      return res.status(500).json({
        success: false,
        message:
          "Google Fit integration is not configured. Please contact administrator.",
      });
    }

    const userId = req.user._id.toString();

    const authUrl = oauth2Client.generateAuthUrl({
      access_type: "offline",
      scope: SCOPES,
      state: userId, // Pass user ID to identify after OAuth
      prompt: "consent", // Force consent screen to get refresh token
    });

    res.json({
      success: true,
      data: { authUrl },
    });
  } catch (error) {
    console.error("Error generating Google Fit auth URL:", error);
    res.status(500).json({
      success: false,
      message: "Failed to generate authorization URL",
    });
  }
};

/**
 * Handle OAuth callback from Google
 * Google redirects here after user authorizes
 */
const handleCallback = async (req, res) => {
  try {
    const { code, state } = req.query;
    const userId = state;

    if (!code || !userId) {
      return res.redirect(
        `${process.env.CLIENT_URL}/dashboard?error=auth_failed`,
      );
    }

    // Exchange authorization code for tokens
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    // Save tokens to user document
    const user = await User.findById(userId);
    if (!user) {
      return res.redirect(
        `${process.env.CLIENT_URL}/dashboard?error=user_not_found`,
      );
    }

    // Store tokens securely
    user.googleFitTokens = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiryDate: tokens.expiry_date,
    };
    user.googleFitConnected = true;
    await user.save();

    // Initial sync
    await syncGoogleFitData(userId).catch((error) =>
      console.error("First Google Fit sync failed:", error.message),
    );

    res.redirect(`${process.env.CLIENT_URL}/dashboard?googlefit=connected`);
  } catch (error) {
    console.error("Error handling Google Fit callback:", error);
    res.redirect(`${process.env.CLIENT_URL}/dashboard?error=auth_failed`);
  }
};

/**
 * Disconnect Google Fit
 */
const disconnect = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    user.googleFitConnected = false;
    user.googleFitTokens = undefined;
    await user.save();

    res.json({
      success: true,
      message: "Google Fit disconnected successfully",
    });
  } catch (error) {
    console.error("Error disconnecting Google Fit:", error);
    res.status(500).json({
      success: false,
      message: "Failed to disconnect Google Fit",
    });
  }
};

/**
 * Get connection status
 */
const getStatus = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select("googleFitConnected");

    res.json({
      success: true,
      data: {
        connected: user.googleFitConnected || false,
      },
    });
  } catch (error) {
    console.error("Error getting Google Fit status:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get connection status",
    });
  }
};

/**
 * Manual sync - fetch latest data from Google Fit
 */
const syncData = async (req, res) => {
  try {
    const userId = req.user._id;
    const { metricsProcessed, failed } = await syncGoogleFitData(userId);
    const total = Object.values(metricsProcessed).reduce((sum, n) => sum + n, 0);

    res.json({
      success: true,
      message:
        total > 0
          ? "Google Fit data synced successfully"
          : "Google Fit is connected, but it has no readings from the last 7 days.",
      data: { total, metricsProcessed, failed },
    });
  } catch (error) {
    // 409, not 401: the MEDXI login itself is fine
    if (isExpiredGrant(error)) {
      return res.status(409).json({
        success: false,
        needsReconnect: true,
        message: "Your Google Fit connection has expired. Please connect it again.",
      });
    }
    console.error("Error syncing Google Fit data:", error);
    res.status(500).json({
      success: false,
      message: "Failed to sync Google Fit data",
    });
  }
};

// Google no longer accepts the saved login: it expired or access was removed
const isExpiredGrant = (error) =>
  error?.message?.includes("invalid_grant") ||
  error?.response?.data?.error === "invalid_grant";

/**
 * Helper function: Sync Google Fit data to database
 */
async function syncGoogleFitData(userId) {
  let usedRefreshToken;
  try {
    const user = await User.findById(userId);
    if (!user || !user.googleFitConnected || !user.googleFitTokens) {
      throw new Error("Google Fit not connected");
    }

    usedRefreshToken = user.googleFitTokens.refreshToken;

    // Set up OAuth client with user's tokens
    const userOAuth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_FIT_CLIENT_ID,
      process.env.GOOGLE_FIT_CLIENT_SECRET,
      process.env.GOOGLE_FIT_REDIRECT_URI,
    );

    userOAuth2Client.setCredentials({
      access_token: user.googleFitTokens.accessToken,
      refresh_token: user.googleFitTokens.refreshToken,
      expiry_date: user.googleFitTokens.expiryDate,
    });

    const fitness = google.fitness({ version: "v1", auth: userOAuth2Client });

    // Time range: last 7 days
    const endTime = Date.now();
    // Start at midnight so the hourly and daily buckets line up on every sync.
    // Counting back from "now" shifted them, and each sync saved new copies.
    const startOfRange = new Date(endTime - 7 * 24 * 60 * 60 * 1000);
    startOfRange.setHours(0, 0, 0, 0);
    const startTime = startOfRange.getTime();

    const metricsProcessed = {
      steps: 0,
      heartRate: 0,
      sleep: 0,
      calories: 0,
      distance: 0,
      weight: 0,
      bloodPressure: 0,
      bloodGlucose: 0,
      oxygenSaturation: 0,
    };

    // When each reading was saved, so old copies can be cleared at the end
    const savedTimes = {};
    const savedAt = (metricType, bucket) => {
      const time = new Date(parseInt(bucket.startTimeMillis));
      (savedTimes[metricType] ||= []).push(time);
      return time;
    };

    const failed = [];
    const noteFailure = (metricType, error) => {
      if (isExpiredGrant(error)) throw error; // nothing else can be read either
      failed.push(metricType);
    };

    // Data source IDs for different metrics
    const dataSources = {
      steps:
        "derived:com.google.step_count.delta:com.google.android.gms:estimated_steps",
      heartRate:
        "derived:com.google.heart_rate.bpm:com.google.android.gms:merge_heart_rate_bpm",
      bloodPressure:
        "derived:com.google.blood_pressure:com.google.android.gms:merged",
      bloodGlucose:
        "derived:com.google.blood_glucose:com.google.android.gms:merged",
      oxygen:
        "derived:com.google.oxygen_saturation:com.google.android.gms:merged",
      sleep: "derived:com.google.sleep.segment:com.google.android.gms:merged",
    };

    // Fetch Steps - Per minute for detailed tracking
    try {
      const stepsResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.step_count.delta",
            },
          ],
          bucketByTime: { durationMillis: 3600000 }, // Hourly buckets for more granular data
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (stepsResponse.data.bucket) {
        for (const bucket of stepsResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              const steps = point.value?.[0]?.intVal;
              if (steps > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "steps",
                    source: "google_fit",
                    timestamp: savedAt("steps", bucket),
                  },
                  {
                    value: steps,
                    unit: "steps",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.steps++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log("Steps data not available or error:", error.message);
      noteFailure("steps", error);
    }

    // Fetch Heart Rate — 5-min buckets for granular Apple Watch data
    try {
      const heartRateResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.heart_rate.bpm",
            },
          ],
          bucketByTime: { durationMillis: 300000 }, // 5-minute buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (heartRateResponse.data.bucket) {
        for (const bucket of heartRateResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              const heartRate = point.value?.[0]?.fpVal;
              if (heartRate > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "heartRate",
                    source: "google_fit",
                    timestamp: savedAt("heartRate", bucket),
                  },
                  {
                    value: Math.round(heartRate),
                    unit: "bpm",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.heartRate++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log("Heart rate data not available or error:", error.message);
      noteFailure("heartRate", error);
    }

    // Fetch Calories Burned
    try {
      const caloriesResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.calories.expended",
            },
          ],
          bucketByTime: { durationMillis: 86400000 }, // Daily buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (caloriesResponse.data.bucket) {
        for (const bucket of caloriesResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              const calories = point.value?.[0]?.fpVal;
              if (calories > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "calories",
                    source: "google_fit",
                    timestamp: savedAt("calories", bucket),
                  },
                  {
                    value: Math.round(calories),
                    unit: "kcal",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.calories++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log("Calories data not available or error:", error.message);
      noteFailure("calories", error);
    }

    // Fetch Distance
    try {
      const distanceResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.distance.delta",
            },
          ],
          bucketByTime: { durationMillis: 86400000 }, // Daily buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (distanceResponse.data.bucket) {
        for (const bucket of distanceResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              const distance = point.value?.[0]?.fpVal;
              if (distance > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "distance",
                    source: "google_fit",
                    timestamp: savedAt("distance", bucket),
                  },
                  {
                    value: (distance / 1000).toFixed(2), // Convert meters to km
                    unit: "km",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.distance++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log("Distance data not available or error:", error.message);
      noteFailure("distance", error);
    }

    // Fetch Weight
    try {
      const weightResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.weight",
            },
          ],
          bucketByTime: { durationMillis: 86400000 }, // Daily buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (weightResponse.data.bucket) {
        for (const bucket of weightResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              const weight = point.value?.[0]?.fpVal;
              if (weight > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "weight",
                    source: "google_fit",
                    timestamp: savedAt("weight", bucket),
                  },
                  {
                    value: weight.toFixed(1),
                    unit: "kg",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.weight++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log("Weight data not available or error:", error.message);
      noteFailure("weight", error);
    }

    // Fetch Blood Pressure
    try {
      const bpResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.blood_pressure",
            },
          ],
          bucketByTime: { durationMillis: 86400000 }, // Daily buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (bpResponse.data.bucket) {
        for (const bucket of bpResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              const systolic = point.value?.[0]?.fpVal;
              // Daily summaries hold average, max and min systolic, then the same for diastolic
              const diastolic = point.value?.[point.value.length > 3 ? 3 : 1]?.fpVal;
              if (systolic > 0 && diastolic > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "bloodPressure",
                    source: "google_fit",
                    timestamp: savedAt("bloodPressure", bucket),
                  },
                  {
                    value: {
                      systolic: Math.round(systolic),
                      diastolic: Math.round(diastolic),
                    },
                    unit: "mmHg",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.bloodPressure++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log("Blood pressure data not available or error:", error.message);
      noteFailure("bloodPressure", error);
    }

    // Fetch Blood Glucose
    try {
      const glucoseResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.blood_glucose",
            },
          ],
          bucketByTime: { durationMillis: 86400000 }, // Daily buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (glucoseResponse.data.bucket) {
        for (const bucket of glucoseResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              // Google Fit uses mmol/L
              const glucose = point.value?.[0]?.fpVal * 18;
              if (glucose > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "bloodGlucose",
                    source: "google_fit",
                    timestamp: savedAt("bloodGlucose", bucket),
                  },
                  {
                    value: glucose.toFixed(1),
                    unit: "mg/dL",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.bloodGlucose++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log("Blood glucose data not available or error:", error.message);
      noteFailure("bloodGlucose", error);
    }

    // Fetch Oxygen Saturation — 15-min buckets for granular data
    try {
      const oxygenResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.oxygen_saturation",
            },
          ],
          bucketByTime: { durationMillis: 900000 }, // 15-minute buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (oxygenResponse.data.bucket) {
        for (const bucket of oxygenResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            for (const point of bucket.dataset[0].point) {
              const oxygen = point.value?.[0]?.fpVal;
              if (oxygen > 0) {
                await HealthMetric.findOneAndUpdate(
                  {
                    userId: userId,
                    metricType: "oxygenSaturation",
                    source: "google_fit",
                    timestamp: savedAt("oxygenSaturation", bucket),
                  },
                  {
                    value: oxygen.toFixed(1),
                    unit: "%",
                    source: "google_fit",
                  },
                  { upsert: true, new: true },
                );
                metricsProcessed.oxygenSaturation++;
              }
            }
          }
        }
      }
    } catch (error) {
      console.log(
        "Oxygen saturation data not available or error:",
        error.message,
      );
      noteFailure("oxygenSaturation", error);
    }

    // Fetch Sleep (total duration per day)
    try {
      const sleepResponse = await fitness.users.dataset.aggregate({
        userId: "me",
        requestBody: {
          aggregateBy: [
            {
              dataTypeName: "com.google.sleep.segment",
            },
          ],
          bucketByTime: { durationMillis: 86400000 }, // Daily buckets
          startTimeMillis: startTime,
          endTimeMillis: endTime,
        },
      });

      if (sleepResponse.data.bucket) {
        for (const bucket of sleepResponse.data.bucket) {
          if (bucket.dataset && bucket.dataset[0]?.point) {
            let totalSleepMinutes = 0;
            for (const point of bucket.dataset[0].point) {
              // 1 = awake, 3 = out of bed
              if ([1, 3].includes(point.value?.[0]?.intVal)) continue;
              const startNanos = parseInt(point.startTimeNanos);
              const endNanos = parseInt(point.endTimeNanos);
              const durationMinutes =
                (endNanos - startNanos) / 1000000 / 1000 / 60;
              totalSleepMinutes += durationMinutes;
            }

            if (totalSleepMinutes > 0) {
              const sleepHours = (totalSleepMinutes / 60).toFixed(1);
              await HealthMetric.findOneAndUpdate(
                {
                  userId: userId,
                  metricType: "sleep",
                  source: "google_fit",
                  timestamp: savedAt("sleep", bucket),
                },
                {
                  value: parseFloat(sleepHours),
                  unit: "hours",
                  source: "google_fit",
                },
                { upsert: true, new: true },
              );
              metricsProcessed.sleep++;
            }
          }
        }
      }
    } catch (error) {
      console.log("Sleep data not available or error:", error.message);
      noteFailure("sleep", error);
    }

    if (failed.length === Object.keys(metricsProcessed).length) {
      throw new Error("Google Fit refused every reading");
    }

    // Clear copies left by earlier syncs, only for readings Google just sent again
    for (const [metricType, times] of Object.entries(savedTimes)) {
      if (failed.includes(metricType)) continue; // only partly saved, so keep the old rows
      await HealthMetric.deleteMany({
        userId,
        metricType,
        source: "google_fit",
        timestamp: { $gte: startOfRange, $lte: new Date(endTime), $nin: times },
      });
    }

    console.log(`✓ Google Fit data synced for user ${userId}`);
    console.log(`  Metrics processed:`, metricsProcessed);
    return { metricsProcessed, failed };
  } catch (error) {
    if (isExpiredGrant(error)) {
      // Matching on the old token keeps a reconnect that happened meanwhile
      await User.updateOne(
        { _id: userId, "googleFitTokens.refreshToken": usedRefreshToken },
        { $set: { googleFitConnected: false }, $unset: { googleFitTokens: 1 } },
      );
    }
    console.error("Error in syncGoogleFitData:", error);
    throw error;
  }
}

module.exports = {
  getAuthUrl,
  handleCallback,
  disconnect,
  getStatus,
  syncData,
};
