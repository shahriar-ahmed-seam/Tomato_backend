import { chromium } from 'playwright';
import { getOrScrapeNovel } from '../src/services/pipeline_service.js';
import fs from 'fs';

async function seed() {
  console.log('Seeding initial novels from tomatomtl.com...');
  const browser = await chromium.launch({ headless: true });
  try {
    const novelIds = [
      "7528242601447672856",
      "7563154897852435481",
      "7550205522633313304",
      "7396080008202030105",
      "7455637045092830233"
    ];
    
    console.log(`Found ${novelIds.length} novels to seed:`, novelIds);
    
    console.log(`Found ${novelIds.length} novels to seed:`, novelIds);
    
    for (const id of novelIds) {
      console.log(`\n--- Scraping ${id} ---`);
      try {
        await getOrScrapeNovel(id);
        console.log(`Successfully scraped ${id}`);
      } catch (err) {
        console.error(`Failed to scrape ${id}:`, err.message);
      }
    }
    
    console.log('\nSeeding complete! You should now see novels in the app.');
  } finally {
    await browser.close();
    process.exit(0);
  }
}

seed().catch(err => {
  console.error('Seed error:', err);
  process.exit(1);
});
