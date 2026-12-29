import { Types } from 'mongoose';
import { ProductModel } from '../src/modules/products/product.model';

export const SAMPLE_COUNT = 20_000;
export const sampleCategoryIds = Array.from({ length: 20 }, () => new Types.ObjectId());
const things = ['Shirt', 'Mug', 'Lamp', 'Chair', 'Bottle', 'Notebook', 'Backpack', 'Candle'];
const colors = ['Red', 'Blue', 'Green', 'Black', 'White'];

export async function insertSampleProducts(): Promise<void> {
  await ProductModel.init();
  await ProductModel.insertMany(
    Array.from({ length: SAMPLE_COUNT }, (_, i) => ({
      name: `${colors[i % colors.length]} ${things[i % things.length]} ${i}`,
      slug: `product-${i}`,
      sku: `SKU-${i}`,
      pricePaise: 10_000 + ((i * 7_919) % 490_000),
      categoryId: sampleCategoryIds[(i * 31) % sampleCategoryIds.length],
      isActive: i % 19 !== 0, // shares no factor with 20, so every category gets both kinds
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000),
    })),
  );
}
