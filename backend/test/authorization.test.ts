import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import {
  conversationSubject,
  defineAbility,
  ownedSubject,
  systemPermissions,
} from '#app/modules/authorization/ability';
import { getConversationPermissions } from '#app/modules/authorization/permissions.service';
import Conversation from '#app/modules/conversations/conversation.model';
import User from '#app/modules/users/user.model';
import { listReports } from '#app/modules/moderation/moderation.service';
import express from 'express';
import { once } from 'node:events';
import { createFixtureSession, fixtureJson, fixtureOrigin } from './fixtures.js';
import { issueAccessToken } from '#app/modules/auth/access-token';
import { protectedRoute } from '#app/modules/auth/auth.middleware';
import conversationRoutes from '#app/modules/conversations/conversation.routes';
import userRoutes from '#app/modules/users/user.routes';
import { globalErrorHandler } from '#app/middlewares/errorHandler';

const owner = new mongoose.Types.ObjectId();
const member = new mongoose.Types.ObjectId();
const outsider = new mongoose.Types.ObjectId();
const group = {
  type: 'group',
  participants: [{ userId: owner }, { userId: member }],
  group: { createdBy: owner },
};

test('CASL evaluates legacy, lean and hydrated conversations consistently', () => {
  const document = new Conversation(group);
  const resources = [group, document, document.toObject()];
  for (const input of resources) {
    const resource = conversationSubject(input);
    const own = defineAbility({ id: owner });
    const regular = defineAbility({ id: member });
    const external = defineAbility({ id: outsider, role: 'moderator' });
    assert.equal(own.can('renameGroup', resource), true);
    assert.equal(own.can('leaveGroup', resource), false);
    assert.equal(regular.can('read', resource), true);
    assert.equal(regular.can('renameGroup', resource), false);
    assert.equal(regular.can('leaveGroup', resource), true);
    assert.equal(external.can('read', resource), false);
    assert.equal(external.can('renameGroup', resource), false);
  }
  const transferred = conversationSubject({
    ...group,
    group: { ownerId: member, createdBy: owner },
  });
  assert.equal(defineAbility({ id: owner }).can('renameGroup', transferred), false);
  assert.equal(defineAbility({ id: member }).can('transferOwnership', transferred), true);
});

test('CASL isolates moderation, author ownership and private channel membership', () => {
  assert.deepEqual(systemPermissions({ id: member }), { reviewReports: false });
  assert.deepEqual(systemPermissions({ id: member, role: 'moderator' }), { reviewReports: true });
  assert.equal(defineAbility({ id: owner }).can('resolveReport', 'Report'), false);
  const privateChannel = conversationSubject({
    ...group,
    channel: { visibility: 'private' },
    participants: [{ userId: owner }],
  });
  assert.equal(defineAbility({ id: member }).can('read', privateChannel), false);
  assert.equal(defineAbility({ id: owner }).can('manageChannelMembers', privateChannel), true);
  const message = ownedSubject('Message', {
    senderId: String(owner),
    memberIds: [String(owner), String(member)],
  });
  assert.equal(defineAbility({ id: owner }).can('edit', message), true);
  assert.equal(defineAbility({ id: member, role: 'moderator' }).can('delete', message), false);
  const removed = ownedSubject('Message', { senderId: String(owner), memberIds: [String(member)] });
  assert.equal(defineAbility({ id: owner }).can('edit', removed), false);
  const schedule = ownedSubject('ScheduledMessage', { senderId: String(owner) });
  assert.equal(defineAbility({ id: member }).can('cancel', schedule), false);
  assert.equal(defineAbility({ id: owner }).can('cancel', schedule), true);
});

const port = process.env.CHIME_TEST_MONGO_PORT;
test(
  'service permissions use current membership and current moderator role',
  { skip: !port },
  async (t) => {
    assert.match(port ?? '', /^\d+$/);
    const database = 'chime_authz_' + randomUUID().replaceAll('-', '');
    await mongoose.connect(`mongodb://127.0.0.1:${port}/${database}?serverSelectionTimeoutMS=5000`);
    t.after(async () => {
      try {
        await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    });
    const [alice, bob] = await User.create(
      ['alice', 'bob'].map((username) => ({
        username,
        email: username + '@example.test',
        displayName: username,
        hashedPassword: 'fixture',
      })),
    );
    process.env.ACCESS_TOKEN_SECRET = randomUUID();
    const session = await createFixtureSession(alice._id);
    const app = express();
    app.use(protectedRoute);
    app.use('/conversations', conversationRoutes);
    app.use('/users', userRoutes);
    app.use(globalErrorHandler);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    const headers = { Authorization: 'Bearer ' + issueAccessToken(alice._id, session._id) };
    const conversation = await Conversation.create({
      type: 'group',
      participants: [{ userId: alice._id }, { userId: bob._id }],
      group: { name: 'Legacy fixture', createdBy: alice._id },
    });
    const cap = await getConversationPermissions({ id: alice._id }, conversation.id);
    assert.equal(cap.renameGroup, true);
    assert.equal(cap.leaveGroup, false);
    const response = await fetch(
      fixtureOrigin(server) + '/conversations/' + conversation.id + '/permissions',
      { headers },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await fixtureJson(response), { permissions: cap });
    const me = await fixtureJson<{
      user: { permissions: { reviewReports: boolean }; hashedPassword?: string };
    }>(await fetch(fixtureOrigin(server) + '/users/me', { headers }));
    assert.equal(me.user.permissions.reviewReports, false);
    assert.equal(me.user.hashedPassword, undefined);
    await Conversation.updateOne({ _id: conversation._id }, { $set: { 'group.ownerId': bob._id } });
    assert.equal(
      (await getConversationPermissions({ id: alice._id }, conversation.id)).renameGroup,
      false,
    );
    await Conversation.updateOne(
      { _id: conversation._id },
      { $pull: { participants: { userId: alice._id } } },
    );
    await assert.rejects(getConversationPermissions({ id: alice._id }, conversation.id), {
      status: 404,
    });
    assert.equal(
      (
        await fetch(fixtureOrigin(server) + '/conversations/' + conversation.id + '/permissions', {
          headers,
        })
      ).status,
      404,
    );
    await assert.rejects(listReports(alice._id, { status: 'open' }), { status: 403 });
    await User.updateOne({ _id: alice._id }, { $set: { role: 'moderator' } });
    assert.deepEqual((await listReports(alice._id, { status: 'open' })).reports, []);
    await User.updateOne({ _id: alice._id }, { $set: { role: 'member' } });
    await assert.rejects(listReports(alice._id, { status: 'open' }), { status: 403 });
  },
);
