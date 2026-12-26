import type { AbilityBuilder } from '@casl/ability';
import type { AppAbility } from '#app/modules/authorization/ability';

export const defineFeedRules = ({ can }: AbilityBuilder<AppAbility>, id: string) => {
  can('read', 'Post', { authorId: id });
  can('read', 'Post', { friendIds: id, deleted: false });
  can('delete', 'Post', { authorId: id });
};
