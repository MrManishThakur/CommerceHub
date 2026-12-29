import type { ClientSession, QueryFilter, SortOrder, Types } from 'mongoose';
import { ProductModel, type ProductDocument } from './product.model';

export interface ProductSearch {
  text?: string;
  categoryIds?: Types.ObjectId[];
  minPrice?: number;
  maxPrice?: number;
  isActive?: boolean;
  sort?: 'newest' | 'price_asc' | 'price_desc';
  page: number;
  limit: number;
}

interface ProductFields {
  name: string;
  slug: string;
  sku: string;
  description?: string;
  pricePaise: number;
  categoryId: string;
}

const SORTS: Record<string, Record<string, SortOrder>> = {
  newest: { createdAt: -1, _id: -1 },
  price_asc: { pricePaise: 1, _id: 1 },
  price_desc: { pricePaise: -1, _id: -1 },
};

function buildFilter(search: ProductSearch): QueryFilter<ProductDocument> {
  const { text, categoryIds, minPrice, maxPrice, isActive } = search;
  return {
    ...(text !== undefined && { $text: { $search: text } }),
    ...(isActive !== undefined && { isActive }),
    ...(categoryIds && { categoryId: { $in: categoryIds } }),
    ...((minPrice !== undefined || maxPrice !== undefined) && {
      pricePaise: {
        ...(minPrice !== undefined && { $gte: minPrice }),
        ...(maxPrice !== undefined && { $lte: maxPrice }),
      },
    }),
  };
}

/** Exported so that scripts/explain-products.ts measures the real query. */
export function buildListQuery(search: ProductSearch) {
  const { text, sort, page, limit } = search;
  const query = ProductModel.find(buildFilter(search))
    .skip((page - 1) * limit)
    .limit(limit);
  return text !== undefined && !sort
    ? query.sort({ score: { $meta: 'textScore' }, _id: -1 })
    : query.sort(SORTS[sort ?? 'newest']);
}

export async function findProducts(
  search: ProductSearch,
): Promise<{ products: ProductDocument[]; total: number }> {
  const [products, total] = await Promise.all([
    buildListQuery(search).exec(),
    ProductModel.countDocuments(buildFilter(search)),
  ]);
  return { products, total };
}

export async function findProductById(
  id: string,
  session: ClientSession | null = null,
): Promise<ProductDocument | null> {
  return ProductModel.findById(id).session(session);
}

export async function findProductsByIds(
  ids: string[],
  session: ClientSession | null = null,
): Promise<ProductDocument[]> {
  return ProductModel.find({ _id: { $in: ids } }).session(session);
}

export async function findProductBySlug(slug: string): Promise<ProductDocument | null> {
  return ProductModel.findOne({ slug });
}

export async function insertProduct(
  fields: ProductFields,
  session: ClientSession,
): Promise<ProductDocument> {
  const [product] = await ProductModel.create([fields], { session });
  return product!;
}

export async function updateProduct(
  id: string,
  changes: Partial<ProductFields>,
  session: ClientSession,
): Promise<ProductDocument | null> {
  return ProductModel.findOneAndUpdate({ _id: id }, changes, {
    session,
    returnDocument: 'after',
  });
}

/** Activates only a product that has a category, checked and written in one step. */
export async function activateProduct(
  id: string,
  session: ClientSession,
): Promise<ProductDocument | null> {
  return ProductModel.findOneAndUpdate(
    { _id: id, categoryId: { $ne: null } },
    { isActive: true },
    { session, returnDocument: 'after' },
  );
}

export async function deactivateProduct(
  id: string,
  session: ClientSession,
): Promise<ProductDocument | null> {
  return ProductModel.findOneAndUpdate(
    { _id: id },
    { isActive: false },
    { session, returnDocument: 'after' },
  );
}

export async function deleteInactiveProduct(id: string, session: ClientSession): Promise<boolean> {
  const result = await ProductModel.deleteOne({ _id: id, isActive: false }, { session });
  return result.deletedCount === 1;
}

export async function hasActiveProducts(
  categoryId: string,
  session: ClientSession,
): Promise<boolean> {
  const found = await ProductModel.exists({ isActive: true, categoryId }).session(session);
  return found !== null;
}

export async function clearCategory(categoryId: string, session: ClientSession): Promise<void> {
  await ProductModel.updateMany(
    { isActive: false, categoryId },
    { categoryId: null },
    { session },
  );
}
