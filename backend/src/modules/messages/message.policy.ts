import type { AbilityBuilder } from '@casl/ability';
import type { AppAbility } from '#app/modules/authorization/ability';

export const defineMessageRules = ({ can }: AbilityBuilder<AppAbility>, id: string) => {
  can(['edit', 'delete'], 'Message', { senderId: id, memberIds: id });
  can(['read', 'cancel'], 'ScheduledMessage', { senderId: id });
};
