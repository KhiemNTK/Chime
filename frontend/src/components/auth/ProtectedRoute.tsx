import { useAuthStore } from "@/stores/useAuthStore";
import { useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router";

export default function ProtectedRoute() {
  const { accessToken, offlineSession, user, loading, refresh } = useAuthStore();
  const [starting, setStarting] = useState(true);
  const { pathname } = useLocation();

  useEffect(() => {
    let mounted = true;
    const initialize = async () => {
      if (!useAuthStore.getState().accessToken) await refresh().catch(() => {});
      if (mounted) setStarting(false);
    };
    void initialize();
    return () => { mounted = false; };
  }, [refresh]);

  useEffect(() => {
    if (!offlineSession) return;
    const reconnect = () => {
      if (navigator.onLine) void refresh().catch(() => {});
    };
    window.addEventListener("online", reconnect);
    const interval = window.setInterval(reconnect, 15_000);
    return () => {
      window.removeEventListener("online", reconnect);
      window.clearInterval(interval);
    };
  }, [offlineSession, refresh]);

  if (starting || loading) return <div className="flex h-screen items-center justify-center">Loading …</div>;
  if (accessToken) return <Outlet />;
  if (offlineSession && user) return pathname === "/" ? <Outlet /> : <Navigate to="/" replace />;
  return <Navigate to="/signin" replace />;
}
