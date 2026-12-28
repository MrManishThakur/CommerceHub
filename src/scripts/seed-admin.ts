import { connectDatabase, disconnectDatabase } from '../config/database';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { UserModel } from '../modules/users/user.model';
import { registerSchema } from '../modules/users/user.schema';
import { seedAdmin } from '../modules/users/user.service';

async function main(): Promise<void> {
  const input = registerSchema.parse({
    name: 'Admin',
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
  });
  await connectDatabase(env.MONGODB_URI);
  await UserModel.init(); // the unique email index must exist before the first insert
  const result = await seedAdmin(input);
  logger.info(result === 'created' ? 'Admin created' : 'An admin already exists, nothing changed');
}

main()
  .catch((err: unknown) => {
    logger.fatal({ err }, 'Could not create the admin. Check ADMIN_EMAIL and ADMIN_PASSWORD.');
    process.exitCode = 1;
  })
  .finally(disconnectDatabase);
