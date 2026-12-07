import App from '../App';
import { GET as getProductsRoute } from './api/products/route';
import { GET as getSettingsRoute } from './api/settings/route';
import { DEFAULT_SETTINGS, type SiteSettings } from '../lib/site-settings';
import type { Product } from '../data/products';

export const revalidate = 60;

async function getInitialStorefrontData(): Promise<{
  initialProducts: Product[];
  initialSettings: SiteSettings;
}> {
  let initialProducts: Product[] = [];
  let initialSettings: SiteSettings = DEFAULT_SETTINGS;

  try {
    const [prodRes, setRes] = await Promise.all([
      getProductsRoute(new Request('http://localhost/api/products')),
      getSettingsRoute(new Request('http://localhost/api/settings')),
    ]);

    const prodData = await prodRes.json().catch(() => null);
    if (prodData?.success && Array.isArray(prodData.products)) {
      initialProducts = prodData.products;
    }

    const setData = await setRes.json().catch(() => null);
    if (setData?.success && setData.settings) {
      initialSettings = { ...DEFAULT_SETTINGS, ...setData.settings };
    }
  } catch {
    // Fallback cleanly if DB is unreachable at build time
  }

  return { initialProducts, initialSettings };
}

export default async function Page() {
  const { initialProducts, initialSettings } = await getInitialStorefrontData();
  return <App initialProducts={initialProducts} initialSettings={initialSettings} />;
}
