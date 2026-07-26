const mongoose = require('mongoose');
const { config } = require('./index');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectDB({ attempts = 5 } = {}) {
  mongoose.set('strictQuery', true);
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await mongoose.connect(config.mongoUri, {
        serverSelectionTimeoutMS: 15000,
        connectTimeoutMS: 15000,
        socketTimeoutMS: 45000,
        maxPoolSize: 10,
      });
      console.log('✅ MongoDB connected');
      return;
    } catch (error) {
      lastError = error;
      const message = error && error.message ? error.message : String(error);
      console.error(`❌ MongoDB connection attempt ${attempt}/${attempts} failed: ${message}`);
      if (attempt < attempts) await sleep(Math.min(5000 * attempt, 15000));
    }
  }

  throw new Error(`MongoDB connection failed after ${attempts} attempts: ${lastError && lastError.message ? lastError.message : lastError}`);
}

module.exports = { connectDB };
