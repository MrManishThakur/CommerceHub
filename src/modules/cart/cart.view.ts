export interface CartItem {
  productId: string;
  quantity: number;
  seenPricePaise: number;
}

export interface CartProduct {
  name: string;
  slug: string;
  sku: string;
  pricePaise: number;
  isActive: boolean;
}

export type CartIssue = 'unavailable' | 'out_of_stock' | 'insufficient_stock';

export interface CartLine {
  productId: string;
  /** null when the product was deleted. */
  name: string | null;
  slug: string | null;
  sku: string | null;
  quantity: number;
  unitPricePaise: number | null;
  lineTotalPaise: number | null;
  /** Set only when the price has changed since the customer last changed this item. */
  previousPricePaise: number | null;
  issue: CartIssue | null;
  /** Set only when there is some stock, but not enough. */
  availableQuantity: number | null;
}

export interface CartView {
  items: CartLine[];
  itemCount: number;
  /** Counts only the items that can be bought as they are. */
  subtotalPaise: number;
  canCheckout: boolean;
}

function findIssue(
  quantity: number,
  product: CartProduct | undefined,
  available: number,
): CartIssue | null {
  if (!product?.isActive) return 'unavailable';
  if (available === 0) return 'out_of_stock';
  return available < quantity ? 'insufficient_stock' : null;
}

/** Combines saved items with current products and stock. Has no side effects. */
export function buildCartView(
  items: CartItem[],
  products: Map<string, CartProduct>,
  stock: Map<string, number>,
): CartView {
  const lines = items.map(({ productId, quantity, seenPricePaise }): CartLine => {
    const product = products.get(productId);
    const available = stock.get(productId) ?? 0;
    const issue = findIssue(quantity, product, available);
    const price = product?.isActive ? product.pricePaise : null;
    return {
      productId,
      name: product?.name ?? null,
      slug: product?.slug ?? null,
      sku: product?.sku ?? null,
      quantity,
      unitPricePaise: price,
      lineTotalPaise: price === null ? null : price * quantity,
      previousPricePaise: price !== null && price !== seenPricePaise ? seenPricePaise : null,
      issue,
      availableQuantity: issue === 'insufficient_stock' ? available : null,
    };
  });
  return {
    items: lines,
    itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
    subtotalPaise: lines.reduce(
      (sum, line) => sum + (line.issue ? 0 : (line.lineTotalPaise ?? 0)),
      0,
    ),
    canCheckout: lines.length > 0 && lines.every((line) => line.issue === null),
  };
}
