import { query } from '../src/db.js';
import { getChapterContent } from '../src/services/pipeline_service.js';

async function testChapter() {
  try {
    const res = await query('SELECT id FROM chapter_meta WHERE novel_id = $1 ORDER BY chapter_number ASC LIMIT 1', ['7528242601447672856']);
    if (res.rows.length === 0) {
      console.log('No chapters found');
      process.exit(0);
    }
    const chapterId = res.rows[0].id;
    console.log(`Testing chapter ID: ${chapterId}`);
    
    const content = await getChapterContent(chapterId);
    console.log('Success!', content.text.substring(0, 100));
  } catch (err) {
    console.error('Failed to get chapter content:', err);
  }
  process.exit(0);
}

testChapter();
