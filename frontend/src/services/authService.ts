import api from "@/lib/axios";

export type DeviceSession = {
  id: string;
  deviceName: string;
  current: boolean;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
};

type SessionPage = { items: DeviceSession[]; nextCursor: string | null };

export const authService = {
  listSessions: async (before?: string, signal?: AbortSignal) => {
    const { data } = await api.get<SessionPage>("/auth/sessions", {
      params: { before },
      signal,
      timeout: 8000,
    });
    return data;
  },
  revokeSession: async (id: string) => {
    await api.delete(`/auth/sessions/${id}`, { timeout: 8000 });
  },

  //sign up method
  signUp: async (
    username: string,
    password: string,
    firstName: string,
    lastName: string,
    email: string
  ) => {
    const res = await api.post(
      "/auth/signup",
      { username, password, firstName, lastName, email },
      { withCredentials: true }
    );
    return res.data;
  },

  //sign in method
  signIn: async (
    username: string,
    password: string,
  ) => {
    const res = await api.post(
      "/auth/signin",
      { username, password},
      { withCredentials: true }
    );
    return res.data;
  },

  //signout method
  signOut: async () => {
    return api.post("/auth/signout");
  },

  //user info method
  fetchMe: async (accessToken: string) => {
    const res = await api.get(
      "/users/me",
      { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 8000 }
    );
    return res.data.user;
  },

  //refresh token method
  refresh: async () => {
    const res = await api.post("/auth/refresh", undefined, { timeout: 8000 });
    return res.data.accessToken;
  }
};
