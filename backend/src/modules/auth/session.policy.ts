import type { AbilityBuilder } from '@casl/ability';
import type { AppAbility } from '#app/modules/authorization/ability';

export const defineSessionRules = ({ can }: AbilityBuilder<AppAbility>, id: string) => {
  can(['read', 'delete'], 'Session', { userId: id });
};
