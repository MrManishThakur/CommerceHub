import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import { ProductModel } from '../src/modules/products/product.model';
import { buildListQuery, type ProductSearch } from '../src/modules/products/product.repository';

/**
 * Compares the real product queries with and without indexes on 20,000 products.
 * Uses its own temporary database and drops it afterwards.
 */
const PRODUCT_COUNT = 20_000;
const RUNS = 7;
const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0';

const categoryIds = Array.from({ length: 20 }, () => new Types.ObjectId());
const things = ['Shirt', 'Mug', 'Lamp', 'Chair', 'Bottle', 'Notebook', 'Backpack', 'Candle'];
const colors = ['Red', 'Blue', 'Green', 'Black', 'White'];

const base: ProductSearch = { isActive: true, page: 1, limit: 20 };
const searches: Record<string, ProductSearch> = {
  'newest first': base,
  'one category, newest first': { ...base, categoryIds: categoryIds.slice(0, 1) },
  '3 categories, cheapest first': {
    ...base,
    categoryIds: categoryIds.slice(0, 3),
    sort: 'price_asc',
  },
  'narrow price range': { ...base, minPrice: 50_000, maxPrice: 51_000, sort: 'price_asc' },
  'page 500, newest first': { ...base, page: 500 },
};

interface Stage {
  stage?: string;
  inputStage?: Stage;
  inputStages?: Stage[];
}
interface Explained {
  queryPlanner: { winningPlan: Stage };
  executionStats: {
    totalDocsExamined: number;
    totalKeysExamined: number;
    nReturned: number;
    executionTimeMillis: number;
  };
}

function stagesOf({ stage, inputStage, inputStages = [] }: Stage): string[] {
  const inputs = inputStage ? [inputStage, ...inputStages] : inputStages;
  return [...new Set([...(stage ? [stage] : []), ...inputs.flatMap(stagesOf)])];
}

async function measure(search: ProductSearch, useIndexes: boolean) {
  const run = async () => {
    const query = buildListQuery(search).lean();
    if (!useIndexes) query.hint({ $natural: 1 });
    return (await query.explain('executionStats')) as unknown as Explained;
  };
  await run(); // warm up, so both cases read from memory
  const results: Explained[] = [];
  for (let i = 0; i < RUNS; i++) results.push(await run());
  const times = results.map((r) => r.executionStats.executionTimeMillis).sort((a, b) => a - b);
  const { queryPlanner, executionStats } = results[0]!;
  return {
    ...executionStats,
    medianMs: times[Math.floor(RUNS / 2)],
    stages: stagesOf(queryPlanner.winningPlan),
  };
}

async function main(): Promise<void> {
  await mongoose.connect(uri, {
    dbName: `explain-${randomUUID()}`,
    serverSelectionTimeoutMS: 5_000,
  });
  try {
    await ProductModel.init();
    await ProductModel.insertMany(
      Array.from({ length: PRODUCT_COUNT }, (_, i) => ({
        name: `${colors[i % colors.length]} ${things[i % things.length]} ${i}`,
        slug: `product-${i}`,
        sku: `SKU-${i}`,
        pricePaise: 10_000 + ((i * 7_919) % 490_000),
        categoryId: categoryIds[(i * 31) % categoryIds.length],
        isActive: i % 19 !== 0, // shares no factor with 20, so every category gets both kinds
        createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000),
      })),
    );

    const rows = [];
    for (const [name, search] of Object.entries(searches)) {
      const without = await measure(search, false);
      const withIndex = await measure(search, true);
      if (withIndex.stages.includes('COLLSCAN')) throw new Error(`"${name}" scans everything`);
      if (withIndex.nReturned !== search.limit) throw new Error(`"${name}" returned too few`);
      rows.push({
        query: name,
        returned: withIndex.nReturned,
        'docs (no index)': without.totalDocsExamined,
        'docs (index)': withIndex.totalDocsExamined,
        'index keys': withIndex.totalKeysExamined,
        'ms (no index)': without.medianMs,
        'ms (index)': withIndex.medianMs,
        'index plan': withIndex.stages.join(' < '),
      });
    }
    console.table(rows);
  } finally {
    await mongoose.connection.dropDatabase();
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
