export interface User {
  _id: string;
  username: string;
  displayName: string;
  email: string;
  role?: "member" | "moderator";
  permissions?: { reviewReports: boolean };
  avatarUrl?: string;
  bio?: string;
  phoneNumber?: string;
  createdAt?: string;
  updatedAt?: string;
}
export interface Friend {
  _id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
}
export interface FriendRequest {
  _id: string;
  from?: Friend | null;
  to?: Friend | null;
  message?: string;
  createdAt: string;
}
