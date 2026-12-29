import type { ClientSession, Types } from 'mongoose';
import { rejectDuplicates, withTransaction } from '../../config/database';
import { AppError } from '../../utils/app-error';
import { resolveSlug } from '../../utils/validation';
import { invalidateProductCache } from '../products/product.cache';
import * as productRepository from '../products/product.repository';
import type { CategoryDocument } from './category.model';
import * as categoryRepository from './category.repository';
import type { CreateCategoryInput, UpdateCategoryInput } from './category.schema';

export interface Category {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
}

export interface CategoryNode extends Category {
  children: CategoryNode[];
}

const notFound = () => new AppError(404, 'Category not found');

function toCategory(category: CategoryDocument): Category {
  return {
    id: category.id,
    name: category.name,
    slug: category.slug,
    parentId: category.ancestors.at(-1)?.toString() ?? null,
  };
}

/** One query, then links children to parents in memory. */
export async function getCategoryTree(): Promise<CategoryNode[]> {
  const categories = await categoryRepository.findAllCategories();
  const nodes = categories.map((category) => ({
    ...toCategory(category),
    children: [] as CategoryNode[],
  }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const roots: CategoryNode[] = [];
  for (const node of nodes) {
    const siblings = node.parentId ? byId.get(node.parentId)?.children : roots;
    siblings?.push(node);
  }
  return roots;
}

export async function getCategory(id: string): Promise<Category> {
  const category = await categoryRepository.findCategoryById(id);
  if (!category) throw notFound();
  return toCategory(category);
}

/** The ancestors of a category placed under `parentId`. */
async function getAncestorsUnder(
  parentId: string | null,
  session: ClientSession,
): Promise<Types.ObjectId[]> {
  if (!parentId) return [];
  const parent = await categoryRepository.lockCategory(parentId, session);
  if (!parent) throw new AppError(400, 'Parent category not found');
  return [...parent.ancestors, parent._id];
}

export async function createCategory(input: CreateCategoryInput): Promise<Category> {
  const { name, parentId } = input;
  const slug = resolveSlug(name, input.slug);
  const category = await rejectDuplicates(() =>
    withTransaction(async (session) => {
      const ancestors = await getAncestorsUnder(parentId, session);
      return categoryRepository.insertCategory({ name, slug, ancestors }, session);
    }),
  );
  return toCategory(category);
}

export async function updateCategory(
  id: string,
  { parentId, ...fields }: UpdateCategoryInput,
): Promise<Category> {
  const category = await rejectDuplicates(() =>
    withTransaction(async (session) => {
      if (parentId === undefined) return categoryRepository.updateCategory(id, fields, session);

      const ancestors = await getAncestorsUnder(parentId, session);
      if (ancestors.some((ancestor) => ancestor.equals(id))) {
        throw new AppError(409, 'A category cannot be moved into itself or its own subcategory');
      }
      const updated = await categoryRepository.updateCategory(id, { ...fields, ancestors }, session);
      await categoryRepository.moveDescendants(id, ancestors, session);
      return updated;
    }),
  );
  if (!category) throw notFound();
  // Product lists include subcategories, so moving a category changes them.
  if (parentId !== undefined) await invalidateProductCache();
  return toCategory(category);
}

export async function deleteCategory(id: string): Promise<void> {
  await withTransaction(async (session) => {
    if (!(await categoryRepository.lockCategory(id, session))) throw notFound();
    if (await categoryRepository.hasChildren(id, session)) {
      throw new AppError(409, 'Move or delete the subcategories first');
    }
    if (await productRepository.hasActiveProducts(id, session)) {
      throw new AppError(409, 'This category still has active products');
    }
    await productRepository.clearCategory(id, session);
    await categoryRepository.deleteCategory(id, session);
  });
}
