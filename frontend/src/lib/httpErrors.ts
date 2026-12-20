import { isAxiosError } from "axios";

export const isTemporaryHttpError = (error: unknown) => {
  if (!isAxiosError(error) || error.code === "ERR_CANCELED") return false;
  const status = error.response?.status;
  return status === undefined || status === 408 || status === 429 || status >= 500;
};
