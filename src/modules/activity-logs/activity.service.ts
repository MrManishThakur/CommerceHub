import type { ClientSession } from 'mongoose';
import { logger } from '../../config/logger';
import { getIndiaDayRange } from '../../utils/india-time';
import type { ActivityDocument } from './activity.model';
import * as activityRepository from './activity.repository';
import type { NewActivity } from './activity.repository';
import type { ListActivitiesInput } from './activity.schema';

/** Saves the record in the same transaction as the change: both happen, or neither. */
export async function recordActivity(activity: NewActivity, session: ClientSession): Promise<void> {
  await activityRepository.insertActivity(activity, session);
}

/** For logins, which change nothing: a problem with the log must not keep anyone out. */
export async function tryRecordActivity(activity: NewActivity): Promise<void> {
  try {
    await activityRepository.insertActivity(activity);
  } catch (err) {
    logger.error({ err, action: activity.action }, 'Activity not recorded');
  }
}

/**
 * Lists the fields that changed, or returns null when none did. Fields in `hide` are named
 * without their values, because they are personal or long.
 */
export function describeChanges<T extends object>(
  before: T,
  after: T,
  { show = [], hide = [] }: { show?: (keyof T & string)[]; hide?: (keyof T & string)[] },
): Record<string, unknown> | null {
  const changes: Record<string, unknown> = {};
  for (const key of [...show, ...hide]) {
    if (before[key] === after[key]) continue;
    changes[key] = hide.includes(key) ? 'changed' : { from: before[key], to: after[key] };
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

function toActivity(activity: ActivityDocument) {
  return {
    id: activity.id as string,
    action: activity.action,
    actorId: activity.actorId?.toString() ?? null,
    targetId: activity.targetId?.toString() ?? null,
    details: (activity.details ?? null) as Record<string, unknown> | null,
    ip: activity.ip ?? null,
    createdAt: activity.createdAt,
  };
}

export async function listActivities({ from, to, ...search }: ListActivitiesInput) {
  const { activities, total } = await activityRepository.findActivities({
    ...search,
    ...(from && { start: getIndiaDayRange(from).start }),
    ...(to && { end: getIndiaDayRange(to).end }),
  });
  return { activities: activities.map(toActivity), total };
}
