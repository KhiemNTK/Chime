import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';

export const protectedRoute = async (req, res, next) => {
  const authHeader = req.get('Authorization');
  const token = authHeader?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return res.status(401).json({ message: 'No token provided' });

  const secret = process.env.ACCESS_TOKEN_SECRET;
  if (!secret) return next(new Error('ACCESS_TOKEN_SECRET is not configured'));

  let claims;
  try {
    claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      return res.status(403).json({ message: 'Invalid token' });
    }
    return next(error);
  }

  if (!mongoose.isObjectIdOrHexString(claims?.userId)) {
    return res.status(403).json({ message: 'Invalid token' });
  }

  const user = await User.findById(claims.userId).select('-hashedPassword');
  if (!user) return res.status(404).json({ message: 'User not found' });

  req.user = user;
  next();
};
