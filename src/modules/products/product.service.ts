import type { ClientSession } from 'mongoose';
import { rejectDuplicates, withTransaction } from '../../config/database';
import { AppError } from '../../utils/app-error';
import { isStaff, type AuthUser } from '../../utils/tokens';
import { resolveSlug } from '../../utils/validation';
import { findSubtreeIds, lockCategory } from '../categories/category.repository';
import { deleteUnreservedInventory, insertInventory } from '../inventory/inventory.repository';
import { cached, invalidateProductCache } from './product.cache';
import type { ProductDocument } from './product.model';
import * as productRepository from './product.repository';
import type { CreateProductInput, ListProductsInput, UpdateProductInput } from './product.schema';

const LIST_TTL_SECONDS = 60;
const DETAIL_TTL_SECONDS = 5 * 60;
/** Shoppers rarely go further, and Redis memory is limited. */
const MAX_CACHED_PAGE = 5;

const notFound = () => new AppError(404, 'Product not found');

function toProduct(product: ProductDocument) {
  return {
    id: product.id as string,
    name: product.name,
    slug: product.slug,
    sku: product.sku,
    description: product.description,
    pricePaise: product.pricePaise,
    categoryId: product.categoryId?.toString() ?? null,
    isActive: product.isActive,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}

export type Product = ReturnType<typeof toProduct>;

interface ProductList {
  products: Product[];
  total: number;
}

/** Staff always read MongoDB. Shoppers may get a cached copy of a popular page. */
export async function listProducts(
  input: ListProductsInput,
  viewer?: AuthUser,
): Promise<ProductList> {
  if (input.status !== 'active' && !isStaff(viewer)) {
    throw new AppError(403, 'Only staff can view inactive products');
  }
  const { q, categoryId, minPrice, maxPrice, sort, page, limit } = input;
  // Free text and price ranges have endless combinations that few shoppers share.
  const isPopular =
    q === undefined && minPrice === undefined && maxPrice === undefined && page <= MAX_CACHED_PAGE;
  if (isStaff(viewer) || !isPopular) return loadProducts(input);

  const name = `list:${categoryId ?? 'all'}:${sort ?? 'newest'}:${page}:${limit}`;
  return cached(name, LIST_TTL_SECONDS, () => loadProducts(input));
}

async function loadProducts({
  q,
  categoryId,
  status,
  ...search
}: ListProductsInput): Promise<ProductList> {
  const { products, total } = await productRepository.findProducts({
    ...search,
    ...(q !== undefined && { text: q }),
    ...(categoryId && { categoryIds: await findSubtreeIds(categoryId) }),
    ...(status !== 'all' && { isActive: status === 'active' }),
  });
  return { products: products.map(toProduct), total };
}

/** Shoppers get 404 for inactive products, so they cannot discover unreleased ones. */
function toVisibleProduct(product: ProductDocument | null, viewer?: AuthUser): Product {
  if (!product || (!product.isActive && !isStaff(viewer))) throw notFound();
  return toProduct(product);
}

export async function getProduct(id: string, viewer?: AuthUser): Promise<Product> {
  const load = async () => toVisibleProduct(await productRepository.findProductById(id), viewer);
  return isStaff(viewer) ? load() : cached(`id:${id}`, DETAIL_TTL_SECONDS, load);
}

export async function getProductBySlug(slug: string, viewer?: AuthUser): Promise<Product> {
  const load = async () =>
    toVisibleProduct(await productRepository.findProductBySlug(slug), viewer);
  return isStaff(viewer) ? load() : cached(`slug:${slug}`, DETAIL_TTL_SECONDS, load);
}

async function requireCategory(id: string, session: ClientSession): Promise<void> {
  if (!(await lockCategory(id, session))) throw new AppError(400, 'Category not found');
}

/** Also creates the product's inventory record, with no stock. */
export async function createProduct(input: CreateProductInput): Promise<Product> {
  const fields = { ...input, slug: resolveSlug(input.name, input.slug) };
  const product = await rejectDuplicates(() =>
    withTransaction(async (session) => {
      await requireCategory(fields.categoryId, session);
      const created = await productRepository.insertProduct(fields, session);
      await insertInventory(created.id, session);
      return created;
    }),
  );
  return toProduct(product);
}

/** Renaming keeps the slug, so existing links keep working. */
export async function updateProduct(id: string, changes: UpdateProductInput): Promise<Product> {
  const product = await rejectDuplicates(() =>
    withTransaction(async (session) => {
      if (changes.categoryId) await requireCategory(changes.categoryId, session);
      return productRepository.updateProduct(id, changes, session);
    }),
  );
  if (!product) throw notFound();
  await invalidateProductCache();
  return toProduct(product);
}

export async function setProductStatus(id: string, isActive: boolean): Promise<Product> {
  const product = isActive
    ? await productRepository.activateProduct(id)
    : await productRepository.deactivateProduct(id);
  if (product) {
    await invalidateProductCache();
    return toProduct(product);
  }
  if (isActive && (await productRepository.findProductById(id))) {
    throw new AppError(409, 'Choose a category before activating this product');
  }
  throw notFound();
}

/** Stock movements are kept as a permanent record. */
export async function deleteProduct(id: string): Promise<void> {
  const deleted = await withTransaction(async (session) => {
    if (!(await productRepository.deleteInactiveProduct(id, session))) return false;
    if (!(await deleteUnreservedInventory(id, session))) {
      throw new AppError(409, 'This product has stock reserved for orders');
    }
    return true;
  });
  if (deleted) return;
  if (await productRepository.findProductById(id)) {
    throw new AppError(409, 'Deactivate the product before deleting it');
  }
  throw notFound();
}
