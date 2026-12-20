import { requiredEnv } from '#app/libs/env';
import mongoose from 'mongoose';

export const database = () => {
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB is disconnected');
  return db;
};

export const connectDB = async () => {
  await mongoose.connect(requiredEnv('MONGODB_CONNECTION_STRING'));
  const topology = await database().admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== 'isdbgrid') {
    throw new Error('MongoDB must be a replica set or sharded cluster to support transactions');
  }
  console.log('Connected to MongoDB with transaction support');
};

export const checkDatabase = async () => {
  if (mongoose.connection.readyState !== 1) throw new Error('MongoDB is disconnected');
  await database().admin().command({ ping: 1 }, { timeoutMS: 1500 });
};

export const closeDatabase = () => mongoose.disconnect();
