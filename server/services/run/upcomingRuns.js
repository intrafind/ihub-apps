// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The signed-in user's work that has not started yet (#3197, #3782): the
 * section "Scheduled" of the Notifications page, behind `GET /api/upcoming-runs`.
 *
 * - **Follow-ups** of the user's chats that wait for their time
 *   (`followups/followUps.js`), while follow-ups are on.
 * - **The next run of each active scheduled task** of the user, when it is
 *   due within {@link UPCOMING_WINDOW_MS}, while scheduled tasks are on.
 *
 * Every source is read by the caller's own id; nothing in the request names
 * whose work this is. An item never carries a follow-up's prompt or a task's
 * prompt: the chat's title or the task's name, and when it is due.
 *
 * @module services/run/upcomingRuns
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';

const COMPONENT = 'UpcomingRuns';

/** How far ahead the next run of a scheduled task is listed. */
export const UPCOMING_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The most items the list holds. */
export const MAX_UPCOMING = 100;

/** The services a call uses; tests inject their own. */
async function servicesOf(deps = {}) {
  const features = deps.features || configCache.getFeatures?.() || {};
  const platform = deps.platform || configCache.getPlatform?.() || {};
  const followUpsOn =
    typeof deps.followUpsOn === 'function'
      ? deps.followUpsOn
      : async () =>
          (await import('../followups/followUpSettings.js')).areFollowUpsConfigured(
            features,
            platform
          );
  const tasksOn =
    typeof deps.tasksOn === 'function'
      ? deps.tasksOn
      : async () =>
          (await import('../scheduler/tasks/taskPolicy.js')).isScheduledTasksConfigured(
            features,
            platform
          );
  return {
    followUpsOn,
    tasksOn,
    queue: deps.queue || null,
    chats: deps.chats || null,
    tasks: deps.tasks || null,
    now: typeof deps.now === 'function' ? deps.now : Date.now
  };
}

/** The follow-ups of a user that wait, as items. */
async function followUpItems(user, services) {
  const queue = services.queue || (await import('./events/EventQueue.js')).getEventQueue();
  if (queue.available === false) return [];
  const chats = services.chats || (await import('../chat/ChatRepository.js')).getChatRepository();
  const events = await queue.pendingOfOwner(user.id, { type: 'followup' });
  const out = [];
  for (const event of events.slice(0, MAX_UPCOMING)) {
    const chat = await chats.getChat(event.chatId).catch(() => null);
    if (!chat || chat.ownerId !== user.id) continue;
    out.push({
      kind: 'followup',
      id: event.id,
      dueAt: event.dueAt,
      chatId: chat.id,
      ...(chat.appId ? { appId: String(chat.appId) } : {}),
      title: typeof chat.title === 'string' ? chat.title : ''
    });
  }
  return out;
}

/** The next runs of a user's active scheduled tasks within the window, as items. */
async function taskItems(user, services) {
  let list = services.tasks;
  if (!list) {
    const [{ ownerIdentity }, { getScheduledTaskRepository }] = await Promise.all([
      import('../scheduler/tasks/taskService.js'),
      import('../scheduler/tasks/ScheduledTaskRepository.js')
    ]);
    const { id: ownerId } = await ownerIdentity(user);
    list = async () => getScheduledTaskRepository().listTasksByOwner(ownerId);
  }
  const until = services.now() + UPCOMING_WINDOW_MS;
  return (await list())
    .filter(task => task?.status === 'active' && typeof task.nextRunAt === 'string')
    .filter(task => {
      const due = Date.parse(task.nextRunAt);
      return Number.isFinite(due) && due <= until;
    })
    .map(task => ({
      kind: 'task',
      id: task.id,
      dueAt: task.nextRunAt,
      taskId: task.id,
      title: typeof task.name === 'string' ? task.name : ''
    }));
}

/**
 * The user's work that has not started yet, the earliest due first.
 *
 * @param {Object} user - the expanded principal of the request
 * @param {Object} [deps] - injected services (tests)
 * @returns {Promise<{items: Object[]}>}
 */
export async function listUpcomingRuns(user, deps = {}) {
  if (typeof user?.id !== 'string' || !user.id || user.id === 'anonymous') return { items: [] };
  const services = await servicesOf(deps);
  const items = [];
  const sources = [
    ['follow-ups', services.followUpsOn, followUpItems],
    ['scheduled tasks', services.tasksOn, taskItems]
  ];
  for (const [name, isOn, read] of sources) {
    try {
      if (await isOn()) items.push(...(await read(user, services)));
    } catch (error) {
      // One source that cannot be read leaves the other listed.
      logger.warn('Upcoming work could not be listed', {
        component: COMPONENT,
        source: name,
        error: error.code || error.message
      });
    }
  }
  items.sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)) || a.id.localeCompare(b.id));
  return { items: items.slice(0, MAX_UPCOMING) };
}

export default listUpcomingRuns;
