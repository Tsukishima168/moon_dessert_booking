// The catalog uses the product UUID plus the customer-facing specification.
// Cart and order IDs instead contain the database variant UUID.
const PRODUCT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const INCH_NUMBERS: Record<string, string> = {
  一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10',
};

export function catalogItemId(id: string, specification?: string | null): string {
  const productId = id.match(PRODUCT_UUID)?.[0] ?? id;
  const spec = typeof specification === 'string' ? specification.trim().toLowerCase().replace(/\s+/g, '') : '';
  if (!spec) return productId;
  const aliases: Record<string, string> = { 鐵盒: 'tin', 單個: 'single' };
  const suffix = (aliases[spec] ?? spec).replace(/^([一二三四五六七八九十]|\d+)(吋|寸|inch)$/, (_, size: string) =>
    `${INCH_NUMBERS[size] ?? size}inch`
  );
  return `${productId}-${suffix}`;
}
