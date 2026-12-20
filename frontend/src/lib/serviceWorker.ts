export const registerChimeWorker = () =>
  navigator.serviceWorker.register(
    `${import.meta.env.BASE_URL}${import.meta.env.PROD ? "chime-worker.js" : "push-worker.js"}`,
    { updateViaCache: "none" },
  );
