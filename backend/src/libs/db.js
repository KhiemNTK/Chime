import mongoose from 'mongoose';

export const connectDB = async () => {
  await mongoose.connect(process.env.MONGODB_CONNECTION_STRING);
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== 'isdbgrid') {
    throw new Error('MongoDB must be a replica set or sharded cluster to support transactions');
  }
  console.log('Connected to MongoDB with transaction support');
};

export const checkDatabase = async () => {
  if (mongoose.connection.readyState !== 1) throw new Error('MongoDB is disconnected');
  await mongoose.connection.db.admin().command({ ping: 1 }, { timeoutMS: 1500 });
};

export const closeDatabase = () => mongoose.disconnect();
