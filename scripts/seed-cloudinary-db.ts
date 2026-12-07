import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { prisma } from '../src/lib/db';
import { uploadBufferToCloudinary, isCloudinaryConfigured } from '../src/lib/image-store';
import { DEFAULT_SETTINGS, DEFAULT_CUSTOM_PAGES } from '../src/lib/site-settings';
import { PRODUCTS } from '../src/data/products';

const ASSET_FILES = [
  { localPath: '/images/hero_editorial_banner_1791119088652.jpg', mime: 'image/jpeg' },
  { localPath: '/images/hero_slide_coords_1791228726563.jpg', mime: 'image/jpeg' },
  { localPath: '/images/hero_slide_ethnic_1791228741882.jpg', mime: 'image/jpeg' },
  { localPath: '/images/brand_story_editorial_1791119191742.jpg', mime: 'image/jpeg' },
  { localPath: '/images/product_kurta_ivory_1791119105107.jpg', mime: 'image/jpeg' },
  { localPath: '/images/product_kurta_olive_1791119121380.jpg', mime: 'image/jpeg' },
  { localPath: '/images/product_kurtaset_sand_1791119136277.jpg', mime: 'image/jpeg' },
  { localPath: '/images/product_kurtaset_rosewood_1791119152298.jpg', mime: 'image/jpeg' },
  { localPath: '/images/product_dress_ochre_1791119165890.jpg', mime: 'image/jpeg' },
  { localPath: '/images/product_coords_charcoal_1791119178003.jpg', mime: 'image/jpeg' },
];

async function uploadWithDeterministicId(localRelPath: string, mime: string): Promise<string> {
  const cleanRel = localRelPath.replace(/^\//, '');
  const diskPath = path.join(process.cwd(), 'public', cleanRel);
  if (!fs.existsSync(diskPath)) {
    throw new Error(`Missing local asset: ${diskPath}`);
  }

  const buffer = fs.readFileSync(diskPath);
  const baseName = path.basename(cleanRel, path.extname(cleanRel));
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  const folder = (process.env.CLOUDINARY_FOLDER || 'aabha-clothing').trim();

  if (cloudName && apiKey && apiSecret) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const paramsToSign = `folder=${folder}&overwrite=true&public_id=${baseName}&timestamp=${timestamp}${apiSecret}`;
    const signature = crypto.createHash('sha1').update(paramsToSign).digest('hex');

    const form = new FormData();
    form.append('file', `data:${mime};base64,${buffer.toString('base64')}`);
    form.append('api_key', apiKey);
    form.append('timestamp', timestamp);
    form.append('folder', folder);
    form.append('public_id', baseName);
    form.append('overwrite', 'true');
    form.append('signature', signature);

    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json();
    if (res.ok && data?.secure_url) {
      return String(data.secure_url);
    }
    throw new Error(`Cloudinary upload failed for ${cleanRel}: ${JSON.stringify(data)}`);
  }

  // Fallback to generic helper
  const url = await uploadBufferToCloudinary(buffer, path.basename(cleanRel), mime);
  return url || localRelPath;
}

async function main() {
  if (!process.env.DATABASE_URL || !prisma) {
    throw new Error('DATABASE_URL is missing in .env');
  }
  if (!isCloudinaryConfigured()) {
    throw new Error('CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are required in .env');
  }

  console.log('1. Uploading editorial & product images to Cloudinary...');
  const urlMap = new Map<string, string>();
  for (const asset of ASSET_FILES) {
    const cloudUrl = await uploadWithDeterministicId(asset.localPath, asset.mime);
    urlMap.set(asset.localPath, cloudUrl);
    console.log(`  ✓ ${asset.localPath} -> ${cloudUrl}`);
  }

  const mapUrl = (p: string | undefined): string => {
    if (!p) return '';
    return urlMap.get(p) || p;
  };

  console.log('\n2. Seeding SiteSetting (site_branding) into Supabase...');
  const seededSettings = {
    ...DEFAULT_SETTINGS,
    heroBanner: mapUrl(DEFAULT_SETTINGS.heroBanner),
    heroCoords: mapUrl(DEFAULT_SETTINGS.heroCoords),
    heroEthnic: mapUrl(DEFAULT_SETTINGS.heroEthnic),
    brandStory: mapUrl(DEFAULT_SETTINGS.brandStory),
    aboutFoundationalPhoto: mapUrl(DEFAULT_SETTINGS.aboutFoundationalPhoto),
    igPhotos: DEFAULT_SETTINGS.igPhotos.map((p) => mapUrl(p)),
    categoryImages: {
      Anarkali: mapUrl('/images/product_dress_ochre_1791119165890.jpg'),
      'Kurta Set': mapUrl('/images/product_kurtaset_sand_1791119136277.jpg'),
      'Co-ord Sets': mapUrl('/images/product_coords_charcoal_1791119178003.jpg'),
      'Chikankari Suit': mapUrl('/images/product_kurta_ivory_1791119105107.jpg'),
    },
    customPages: DEFAULT_CUSTOM_PAGES.map((cp) => ({
      ...cp,
      heroImage: mapUrl(cp.heroImage),
    })),
  };

  await prisma.siteSetting.upsert({
    where: { id: 'site_branding' },
    update: { data: seededSettings as any },
    create: { id: 'site_branding', data: seededSettings as any },
  });
  console.log('  ✓ Saved SiteSetting id="site_branding"');

  console.log('\n3. Seeding products & reviews into Supabase...');
  for (const prod of PRODUCTS) {
    const primaryImage = mapUrl(prod.primaryImage);
    const secondaryImage = mapUrl(prod.secondaryImage);
    const serializedGallery = prod.gallery.map((g) =>
      JSON.stringify({
        url: mapUrl(g.url),
        label: g.label,
        focalClass: g.focalClass || 'object-center',
      })
    );

    const mappedColors = prod.colors?.map((c) => ({
      ...c,
      ...(c.imageUrl ? { imageUrl: mapUrl(c.imageUrl) } : {}),
    }));

    const highlights = mappedColors && mappedColors.length > 0
      ? [...prod.highlights, `__COLORS__:${JSON.stringify(mappedColors)}`]
      : prod.highlights;

    await prisma.product.upsert({
      where: { id: prod.id },
      update: {
        sku: prod.sku,
        name: prod.name,
        category: prod.category,
        price: prod.price,
        originalPrice: prod.originalPrice ?? null,
        inStock: prod.inStock,
        isNewArrival: prod.isNewArrival,
        isCurated: prod.isCurated,
        primaryImage,
        secondaryImage,
        gallery: serializedGallery,
        sizes: prod.sizes,
        description: prod.description,
        fabric: prod.fabric,
        colorName: prod.colorName,
        highlights,
        fabricAndCare: prod.fabricAndCare,
      },
      create: {
        id: prod.id,
        sku: prod.sku,
        name: prod.name,
        category: prod.category,
        price: prod.price,
        originalPrice: prod.originalPrice ?? null,
        inStock: prod.inStock,
        isNewArrival: prod.isNewArrival,
        isCurated: prod.isCurated,
        primaryImage,
        secondaryImage,
        gallery: serializedGallery,
        sizes: prod.sizes,
        description: prod.description,
        fabric: prod.fabric,
        colorName: prod.colorName,
        highlights,
        fabricAndCare: prod.fabricAndCare,
      },
    });

    for (const rev of prod.reviews || []) {
      await prisma.review.upsert({
        where: { id: rev.id },
        update: {
          productId: prod.id,
          productName: prod.name,
          author: rev.author,
          sizePurchased: rev.sizePurchased,
          rating: rev.rating,
          date: rev.date,
          title: rev.title,
          comment: rev.comment,
        },
        create: {
          id: rev.id,
          productId: prod.id,
          productName: prod.name,
          author: rev.author,
          sizePurchased: rev.sizePurchased,
          rating: rev.rating,
          date: rev.date,
          title: rev.title,
          comment: rev.comment,
        },
      });
    }
  }
  console.log(`  ✓ Seeded ${PRODUCTS.length} products into Supabase Product table`);

  console.log('\n4. Migrating local users from data/users.json (if any)...');
  const usersFile = path.join(process.cwd(), 'data', 'users.json');
  if (fs.existsSync(usersFile)) {
    const localUsers = JSON.parse(fs.readFileSync(usersFile, 'utf-8'));
    if (Array.isArray(localUsers)) {
      for (const u of localUsers) {
        if (u?.id && u?.email && u?.passwordHash) {
          await prisma.user.upsert({
            where: { email: String(u.email).toLowerCase() },
            update: {},
            create: {
              id: String(u.id),
              name: String(u.name || 'Patron'),
              email: String(u.email).toLowerCase(),
              phone: String(u.phone || ''),
              passwordHash: String(u.passwordHash),
            },
          });
        }
      }
      console.log(`  ✓ Migrated ${localUsers.length} user(s)`);
    }
  }

  await prisma.$disconnect();
  console.log('\nAll Cloudinary uploads and Supabase seeding completed successfully!');
}

main().catch(async (err) => {
  console.error('Seed failed:', err);
  if (prisma) await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
