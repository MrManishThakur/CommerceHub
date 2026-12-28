import request from 'supertest';
import { createApp } from '../../src/app';
import { CategoryModel } from '../../src/modules/categories/category.model';
import { ProductModel } from '../../src/modules/products/product.model';
import { signAccessToken } from '../../src/utils/tokens';
import { connectTestDatabase, dropTestDatabase } from '../setup/database';

const app = createApp();
const manager = `Bearer ${signAccessToken({ id: 'a'.repeat(24), role: 'manager' })}`;
const MISSING_ID = 'f'.repeat(24);

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(() => Promise.all([CategoryModel.deleteMany({}), ProductModel.deleteMany({})]));

const send = (method: 'post' | 'patch' | 'delete', path: string, body?: object) =>
  request(app)[method](`/api/v1${path}`).set('Authorization', manager).send(body);
const get = (path: string) => request(app).get(`/api/v1${path}`);

async function addCategory(name: string, parentId: string | null = null): Promise<string> {
  const res = await send('post', '/categories', { name, parentId }).expect(201);
  return res.body.data.category.id;
}

const productBody = (name: string, categoryId: string, extra: object = {}) => ({
  name,
  sku: name.replaceAll(' ', '-'),
  pricePaise: 10_000,
  categoryId,
  ...extra,
});

async function addProduct(name: string, categoryId: string, extra: object = {}): Promise<string> {
  const res = await send('post', '/products', productBody(name, categoryId, extra)).expect(201);
  return res.body.data.product.id;
}

async function addActiveProduct(name: string, categoryId: string, extra: object = {}) {
  const id = await addProduct(name, categoryId, extra);
  await send('patch', `/products/${id}/status`, { isActive: true }).expect(200);
  return id;
}

const namesFrom = async (query: string): Promise<string[]> => {
  const res = await get(`/products?${query}`).expect(200);
  return res.body.data.products.map((p: { name: string }) => p.name);
};

describe('categories', () => {
  it('returns a nested tree', async () => {
    const clothes = await addCategory('Clothes');
    const shirts = await addCategory('Shirts', clothes);
    await addCategory('Polo', shirts);

    const res = await get('/categories').expect(200);
    expect(res.body.data.categories).toMatchObject([
      { slug: 'clothes', children: [{ slug: 'shirts', children: [{ slug: 'polo', children: [] }] }] },
    ]);
  });

  it('rejects a missing parent, a duplicate slug and a name with no usable slug', async () => {
    await send('post', '/categories', { name: 'A', parentId: MISSING_ID }).expect(400);
    await addCategory('Shirts');
    const res = await send('post', '/categories', { name: 'shirts' }).expect(409);
    expect(res.body.errors).toEqual([{ path: 'slug', message: 'Already in use' }]);
    await send('post', '/categories', { name: 'कमीज' }).expect(400);
    await send('post', '/categories', { name: 'कमीज', slug: 'kameez' }).expect(201);
  });

  it('moves a whole branch', async () => {
    const [a, b] = [await addCategory('A'), await addCategory('B')];
    const child = await addCategory('Child', a);
    const grandchild = await addCategory('Grandchild', child);

    await send('patch', `/categories/${child}`, { parentId: b }).expect(200);
    const moved = await CategoryModel.findById(grandchild).lean();
    expect(moved?.ancestors.map(String)).toEqual([b, child]);

    await send('patch', `/categories/${child}`, { parentId: null }).expect(200);
    const atRoot = await CategoryModel.findById(grandchild).lean();
    expect(atRoot?.ancestors.map(String)).toEqual([child]);
  });

  it('blocks circular nesting', async () => {
    const a = await addCategory('A');
    const b = await addCategory('B', a);
    await send('patch', `/categories/${a}`, { parentId: a }).expect(409);
    await send('patch', `/categories/${a}`, { parentId: b }).expect(409);
  });

  it('blocks a cycle made by two simultaneous moves', async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b] = [await addCategory(`A${round}`), await addCategory(`B${round}`)];
      const results = await Promise.all([
        send('patch', `/categories/${a}`, { parentId: b }),
        send('patch', `/categories/${b}`, { parentId: a }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    }
  });

  it('returns 404 for unknown categories', async () => {
    await get(`/categories/${MISSING_ID}`).expect(404);
    await send('patch', `/categories/${MISSING_ID}`, { name: 'X' }).expect(404);
    await send('patch', `/categories/${MISSING_ID}`, { parentId: null }).expect(404);
    await send('delete', `/categories/${MISSING_ID}`).expect(404);
  });
});

describe('deleting categories', () => {
  it('is blocked by subcategories and active products', async () => {
    const parent = await addCategory('Parent');
    const child = await addCategory('Child', parent);
    await send('delete', `/categories/${parent}`).expect(409);

    const product = await addActiveProduct('Mug', child);
    await send('delete', `/categories/${child}`).expect(409);

    await send('patch', `/products/${product}/status`, { isActive: false }).expect(200);
    await send('delete', `/categories/${child}`).expect(200);
    await send('delete', `/categories/${parent}`).expect(200);
  });

  it('leaves inactive products without a category, and they cannot be activated', async () => {
    const category = await addCategory('Old');
    const product = await addProduct('Mug', category);
    await send('delete', `/categories/${category}`).expect(200);
    await send('patch', `/products/${product}/status`, { isActive: true }).expect(409);

    const other = await addCategory('New');
    await send('patch', `/products/${product}`, { categoryId: other }).expect(200);
    await send('patch', `/products/${product}/status`, { isActive: true }).expect(200);
  });

  it('never leaves a product pointing at a deleted category', async () => {
    for (let round = 0; round < 10; round++) {
      const category = await addCategory(`C${round}`);
      const existing = await addProduct(`Existing ${round}`, category);
      await Promise.all([
        send('delete', `/categories/${category}`),
        send('post', '/products', productBody(`New ${round}`, category)),
        send('patch', `/products/${existing}/status`, { isActive: true }),
      ]);
      if (await CategoryModel.exists({ _id: category })) continue;
      expect(await ProductModel.countDocuments({ categoryId: category })).toBe(0);
      expect(await ProductModel.countDocuments({ categoryId: null, isActive: true })).toBe(0);
    }
  });
});

describe('products', () => {
  let category: string;
  beforeEach(async () => {
    category = await addCategory('Home');
  });

  it('starts inactive and hidden, and is public once activated', async () => {
    const id = await addProduct('Blue Mug', category);
    await get(`/products/${id}`).expect(404);
    await get('/products/slug/blue-mug').expect(404);
    await get(`/products/${id}`).set('Authorization', manager).expect(200);

    await send('patch', `/products/${id}/status`, { isActive: true }).expect(200);
    const res = await get('/products/slug/blue-mug').expect(200);
    expect(res.body.data.product).toMatchObject({ id, sku: 'BLUE-MUG', pricePaise: 10_000 });
  });

  it('rejects duplicate SKUs, even with different letter case', async () => {
    await addProduct('One', category, { sku: 'abc-1' });
    const res = await send(
      'post',
      '/products',
      productBody('Two', category, { sku: 'ABC-1' }),
    ).expect(409);
    expect(res.body.errors).toEqual([{ path: 'sku', message: 'Already in use' }]);
  });

  it('allows a SKU once when it is sent many times at once', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        send('post', '/products', productBody(`Mug ${n}`, category, { sku: 'SAME' })),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
  });

  it('rejects an unknown category on create and update', async () => {
    await send('post', '/products', productBody('Mug', MISSING_ID)).expect(400);
    const id = await addProduct('Mug', category);
    await send('patch', `/products/${id}`, { categoryId: MISSING_ID }).expect(400);
  });

  it('changes only the given fields and keeps the slug', async () => {
    const id = await addProduct('Mug', category);
    const res = await send('patch', `/products/${id}`, { name: 'Cup' }).expect(200);
    expect(res.body.data.product).toMatchObject({ name: 'Cup', slug: 'mug', pricePaise: 10_000 });
  });

  it('deletes only inactive products', async () => {
    const id = await addActiveProduct('Mug', category);
    await send('delete', `/products/${id}`).expect(409);
    await send('patch', `/products/${id}/status`, { isActive: false }).expect(200);
    await send('delete', `/products/${id}`).expect(200);
    await send('delete', `/products/${id}`).expect(404);
    await send('patch', `/products/${id}/status`, { isActive: true }).expect(404);
  });
});

describe('listing products', () => {
  it('filters, searches, sorts and pages', async () => {
    const home = await addCategory('Home');
    const kitchen = await addCategory('Kitchen', home);
    const toys = await addCategory('Toys');
    await addActiveProduct('Red Mug', kitchen, { pricePaise: 30_000 });
    await addActiveProduct('Blue Mug', kitchen, { pricePaise: 10_000 });
    await addActiveProduct('Lamp', home, { pricePaise: 20_000, description: 'Shines on a mug' });
    await addActiveProduct('Robot', toys, { pricePaise: 40_000, sku: 'RBT-77' });
    await addProduct('Secret Mug', kitchen);

    expect(await namesFrom('')).toEqual(['Robot', 'Lamp', 'Blue Mug', 'Red Mug']);
    expect(await namesFrom('sort=price_asc')).toEqual(['Blue Mug', 'Lamp', 'Red Mug', 'Robot']);
    // The parent category includes its subcategories.
    expect(await namesFrom(`categoryId=${home}&sort=price_desc`)).toEqual([
      'Red Mug',
      'Lamp',
      'Blue Mug',
    ]);
    expect(await namesFrom('minPrice=20000&maxPrice=30000&sort=price_asc')).toEqual([
      'Lamp',
      'Red Mug',
    ]);

    // A match in the name ranks above a match in the description.
    const found = await namesFrom('q=mug');
    expect(found).toHaveLength(3);
    expect(found[2]).toBe('Lamp');
    expect(await namesFrom('q=rbt-77')).toEqual(['Robot']);
    expect(await namesFrom('q=nothing')).toEqual([]);

    const staff = await get('/products?status=inactive').set('Authorization', manager).expect(200);
    expect(staff.body.data.products.map((p: { name: string }) => p.name)).toEqual(['Secret Mug']);
  });

  it('pages through equal prices without repeats or gaps', async () => {
    const category = await addCategory('Home');
    await ProductModel.insertMany(
      Array.from({ length: 25 }, (_, i) => ({
        name: `P${i}`,
        slug: `p-${i}`,
        sku: `P-${i}`,
        pricePaise: 5_000,
        categoryId: category,
        isActive: true,
      })),
    );
    const pages = [];
    for (const page of [1, 2, 3]) pages.push(...(await namesFrom(`sort=price_asc&limit=10&page=${page}`)));
    expect(new Set(pages).size).toBe(25);

    const res = await get('/products?limit=10&page=4').expect(200);
    expect(res.body.data.products).toEqual([]);
    expect(res.body.meta).toEqual({ page: 4, limit: 10, total: 25, totalPages: 3 });
  });
});
