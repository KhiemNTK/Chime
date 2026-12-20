import { useAuthStore } from "@/stores/useAuthStore";
import axios, { type AxiosError, type InternalAxiosRequestConfig } from "axios";

type SessionRequest = InternalAxiosRequestConfig & { sender?: string; refreshed?: boolean };

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  withCredentials: true,
});

api.interceptors.request.use((request: SessionRequest) => {
  const { accessToken, user } = useAuthStore.getState();
  request.sender ??= user?._id;
  if (accessToken && !request.headers.has("Authorization")) {
    request.headers.set("Authorization", `Bearer ${accessToken}`);
  }
  return request;
}, undefined, { synchronous: true });

api.interceptors.response.use(undefined, async (error: AxiosError<{ message?: string }>) => {
  const request: SessionRequest | undefined = error.config;
  if (!request?.sender || request.refreshed || request.url === "/users/me" ||
      error.response?.status !== 403 || error.response.data?.message !== "Invalid token") {
    throw error;
  }
  const before = useAuthStore.getState();
  if (before.user?._id !== request.sender) throw error;
  request.refreshed = true;
  if (request.headers.get("Authorization") === `Bearer ${before.accessToken}`) await before.refresh();
  const { accessToken, user } = useAuthStore.getState();
  if (!accessToken || user?._id !== request.sender) throw error;
  request.headers.set("Authorization", `Bearer ${accessToken}`);
  return api(request);
});

export default api;
