import { createContext, useContext, useEffect, useState } from "react";
import api from "@/lib/axios";
import { useAuthStore } from "@/stores/useAuthStore";
import { useSocketStore } from "@/stores/useSocketStore";
import type { GroupChange } from "@/types/chat";
import { isAxiosError } from "axios";

export type ConversationPermissions = Record<
  | "sendMessage"
  | "scheduleMessage"
  | "renameGroup"
  | "addMembers"
  | "removeMembers"
  | "transferOwnership"
  | "leaveGroup"
  | "createChannel"
  | "renameChannel"
  | "manageChannelMembers",
  boolean
>;
const denied: ConversationPermissions = {
  sendMessage: false,
  scheduleMessage: false,
  renameGroup: false,
  addMembers: false,
  removeMembers: false,
  transferOwnership: false,
  leaveGroup: false,
  createChannel: false,
  renameChannel: false,
  manageChannelMembers: false,
};
export const ConversationPermissionsContext = createContext(denied);
export const useConversationPermissions = () =>
  useContext(ConversationPermissionsContext);

export const useLoadConversationPermissions = (
  conversationId: string,
  groupId?: string,
) => {
  const token = useAuthStore((state) => state.accessToken);
  const userId = useAuthStore((state) => state.user?._id);
  const socket = useSocketStore((state) => state.socket);
  const [result, setResult] = useState<{
    userId?: string;
    token: string;
    conversationId: string;
    value: ConversationPermissions;
  }>();
  useEffect(() => {
    if (!token) return;
    let request: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      clearTimeout(retry);
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setResult(undefined);
      void api
        .get<{ permissions: ConversationPermissions }>(
          `/conversations/${conversationId}/permissions`,
          {
            signal: controller.signal,
            timeout: 8000,
          },
        )
        .then(({ data }) => {
          if (!controller.signal.aborted)
            setResult({
              userId,
              token,
              conversationId,
              value: data.permissions,
            });
        })
        .catch((error: unknown) => {
          if (
            !controller.signal.aborted &&
            (!isAxiosError(error) ||
              !error.response ||
              error.response.status >= 500)
          ) {
            retry = setTimeout(reload, 15_000);
          }
        });
    };
    const groupChanged = (event: GroupChange) => {
      if (
        event.conversationId === conversationId ||
        event.conversationId === groupId ||
        (groupId && event.groupId === groupId)
      )
        reload();
    };
    const directoryChanged = (event: { groupId: string }) => {
      if (event.groupId === (groupId ?? conversationId)) reload();
    };
    const rejected = (event: Event) => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : undefined;
      if (detail === conversationId) reload();
    };
    reload();
    socket
      ?.on("chat-ready", reload)
      .on("group-updated", groupChanged)
      .on("group-access-revoked", groupChanged)
      .on("channels-changed", directoryChanged)
      .on("friends-changed", reload);
    window.addEventListener("chime-permissions-rejected", rejected);
    window.addEventListener("chime-sync-state-changed", rejected);
    return () => {
      request?.abort();
      clearTimeout(retry);
      socket
        ?.off("chat-ready", reload)
        .off("group-updated", groupChanged)
        .off("group-access-revoked", groupChanged)
        .off("channels-changed", directoryChanged)
        .off("friends-changed", reload);
      window.removeEventListener("chime-permissions-rejected", rejected);
      window.removeEventListener("chime-sync-state-changed", rejected);
    };
  }, [conversationId, groupId, socket, token, userId]);
  return result?.userId === userId &&
    result?.token === token &&
    result?.conversationId === conversationId
    ? result.value
    : denied;
};
