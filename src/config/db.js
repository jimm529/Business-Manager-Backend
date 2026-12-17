import mongoose from 'mongoose';
import dns from 'dns';
import { ensureLotIndexes } from '../models/Lot.js';

export const connectDB = async (customUri) => {
  const uri = customUri || process.env.MONGODB_URI?.trim() || process.env.MONGO_URI?.trim();
  if (!uri) {
    console.error('\nFATAL: MONGODB_URI environment variable is not defined. Set it in .env (local) or the hosting environment.');
    throw new Error('MONGODB_URI is not configured');
  }

  // If using MongoDB Atlas SRV URI, ensure public DNS servers (Google / Cloudflare)
  // are available to avoid Windows/ISP local querySrv ECONNREFUSED issues.
  if (uri.startsWith('mongodb+srv://')) {
    try {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
    } catch {
      // Fallback silently if custom DNS cannot be set
    }
  }

  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 8000,
    });
    console.log(`[MongoDB] Connected: ${conn.connection.host} (${conn.connection.name})`);
    await ensureLotIndexes();
    return conn;
  } catch (error) {
    console.error(`[MongoDB] Connection Error: ${error.message}`);
    console.warn(`[MongoDB] Ensure MongoDB is reachable or verify MONGODB_URI in .env`);
  }
};
