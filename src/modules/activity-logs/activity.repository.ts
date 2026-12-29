import type { ClientSession, QueryFilter } from 'mongoose';
import { ActivityModel, type ActivityAction, type ActivityDocument } from './activity.model';

export interface NewActivity {
  action: ActivityAction;
  actorId: string | null;
  targetId: string | null;
  /** Never put passwords, tokens or contact details in here. */
  details?: Record<string, unknown>;
  ip?: string;
}

export interface ActivitySearch {
  action?: ActivityAction;
  actorId?: string;
  targetId?: string;
  start?: Date;
  end?: Date;
  page: number;
  limit: number;
}

export async function insertActivity(
  activity: NewActivity,
  session: ClientSession | null = null,
): Promise<void> {
  await ActivityModel.create([activity], { session });
}

export async function findActivities({
  start,
  end,
  page,
  limit,
  ...search
}: ActivitySearch): Promise<{ activities: ActivityDocument[]; total: number }> {
  const filter: QueryFilter<ActivityDocument> = {
    ...search,
    ...((start || end) && { createdAt: { ...(start && { $gte: start }), ...(end && { $lt: end }) } }),
  };
  const [activities, total] = await Promise.all([
    ActivityModel.find(filter)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    ActivityModel.countDocuments(filter),
  ]);
  return { activities, total };
}

/** An IP address is personal data, so it goes when the account is deleted. */
export async function removeIpAddresses(userId: string, session: ClientSession): Promise<void> {
  await ActivityModel.updateMany({ targetId: userId }, { $unset: { ip: 1 } }, { session });
}
