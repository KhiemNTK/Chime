import 'dotenv/config';
import { closeDatabase, connectDB } from '#app/libs/db';
import User from '#app/modules/users/user.model';

const [username, role] = process.argv.slice(2);
if (!username?.trim() || !['member', 'moderator'].includes(role)) {
  console.error('Usage: npm run moderation:role -- <username> <member|moderator>');
  process.exitCode = 1;
} else {
  try {
    await connectDB();
    const result = await User.updateOne(
      { username: username.trim().toLowerCase() },
      { $set: { role } },
      { runValidators: true },
    );
    if (!result.matchedCount) {
      console.error('User not found');
      process.exitCode = 1;
    } else console.log(`Account role set to ${role}`);
  } finally {
    await closeDatabase();
  }
}
