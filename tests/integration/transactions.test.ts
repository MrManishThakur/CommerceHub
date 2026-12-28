import mongoose from 'mongoose';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const Note = mongoose.model('Note', new mongoose.Schema({ text: String }));

beforeAll(async () => {
  await connectTestDatabase();
  await Note.createCollection();
});
afterAll(dropTestDatabase);
beforeEach(() => Note.deleteMany({}));

// Proves the test database is a replica set. A standalone MongoDB rejects transactions.
describe('MongoDB transactions', () => {
  it('commits all writes together', async () => {
    await mongoose.connection.transaction(async (session) => {
      await Note.create([{ text: 'a' }], { session });
      await Note.create([{ text: 'b' }], { session });
    });
    expect(await Note.countDocuments()).toBe(2);
  });

  it('rolls back every write when one step fails', async () => {
    await expect(
      mongoose.connection.transaction(async (session) => {
        await Note.create([{ text: 'a' }], { session });
        throw new Error('fail');
      }),
    ).rejects.toThrow('fail');
    expect(await Note.countDocuments()).toBe(0);
  });
});
