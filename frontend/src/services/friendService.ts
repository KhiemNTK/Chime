import api from "@/lib/axios";
import type { Friend, FriendRequest } from "@/types/user";

export interface FriendDirectory {
  friends: Friend[];
  received: FriendRequest[];
  sent: FriendRequest[];
}

const listFriends = async (signal: AbortSignal) => {
  const { data } = await api.get<{ formattedFriends: Friend[] }>("/friends", { signal });
  return data.formattedFriends;
};

export const friendService = {
  listFriends,
  async findByUsername(username: string) {
    const { data } = await api.get<{ user: Friend | null }>("/users/search", {
      params: { username },
    });
    return data.user;
  },

  async loadDirectory(signal: AbortSignal): Promise<FriendDirectory> {
    const [friends, requests] = await Promise.all([
      listFriends(signal),
      api.get<Pick<FriendDirectory, "received" | "sent">>("/friends/requests", {
        signal,
      }),
    ]);
    return { friends, ...requests.data };
  },

  async sendRequest(to: string) {
    await api.post("/friends/requests", { to });
  },

  async respondToRequest(requestId: string, response: "accept" | "decline") {
    await api.post(`/friends/requests/${requestId}/${response}`);
  },
};
