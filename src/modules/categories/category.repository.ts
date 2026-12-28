import { Types, type ClientSession } from 'mongoose';
import { CategoryModel, type CategoryDocument } from './category.model';

interface CategoryFields {
  name: string;
  slug: string;
  ancestors: Types.ObjectId[];
}

export async function findAllCategories(): Promise<CategoryDocument[]> {
  return CategoryModel.find().sort({ name: 1, _id: 1 });
}

export async function findCategoryById(id: string): Promise<CategoryDocument | null> {
  return CategoryModel.findById(id);
}

/** The category itself and everything nested below it. */
export async function findSubtreeIds(id: string): Promise<Types.ObjectId[]> {
  const descendants = await CategoryModel.find({ ancestors: id }).select('_id').lean();
  return [new Types.ObjectId(id), ...descendants.map(({ _id }) => _id)];
}

/**
 * Reads a category and writes to it, so that a transaction relying on this category
 * conflicts with one that deletes or moves it. MongoDB then retries one of them.
 * Reading alone would not conflict, and both could commit.
 */
export async function lockCategory(
  id: string,
  session: ClientSession,
): Promise<CategoryDocument | null> {
  return CategoryModel.findOneAndUpdate(
    { _id: id },
    { $inc: { lockVersion: 1 } },
    { session, timestamps: false, returnDocument: 'after' },
  );
}

export async function insertCategory(
  fields: CategoryFields,
  session: ClientSession,
): Promise<CategoryDocument> {
  const [category] = await CategoryModel.create([fields], { session });
  return category!;
}

export async function updateCategory(
  id: string,
  changes: Partial<CategoryFields>,
  session: ClientSession,
): Promise<CategoryDocument | null> {
  return CategoryModel.findOneAndUpdate({ _id: id }, changes, {
    session,
    returnDocument: 'after',
  });
}

/** After a move, replaces the part of each descendant's path that was above the category. */
export async function moveDescendants(
  id: string,
  newAncestors: Types.ObjectId[],
  session: ClientSession,
): Promise<void> {
  const categoryId = new Types.ObjectId(id);
  const position = { $indexOfArray: ['$ancestors', categoryId] };
  const fromCategoryDown = { $slice: ['$ancestors', position, { $size: '$ancestors' }] };
  await CategoryModel.updateMany(
    { ancestors: categoryId },
    [{ $set: { ancestors: { $concatArrays: [newAncestors, fromCategoryDown] } } }],
    { session, updatePipeline: true },
  );
}

export async function hasChildren(id: string, session: ClientSession): Promise<boolean> {
  return (await CategoryModel.exists({ ancestors: id }).session(session)) !== null;
}

export async function deleteCategory(id: string, session: ClientSession): Promise<void> {
  await CategoryModel.deleteOne({ _id: id }, { session });
}
