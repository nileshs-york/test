import { test, expect, Page } from '@playwright/test';

test.use({ storageState: 'playwright/.auth/hubspot.json' });

// ---------- Helpers ----------

// आज की तारीख -> YYYY-MM-DD (portal timezone अलग हो तो यहाँ बदलें)
function todayISO(tz = 'Asia/Kolkata'): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

// HubSpot format: MM/DD/YYYY
function normalizeDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;

  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (m) {
    const [, mm, dd, yyyy] = m; // MM/DD/YYYY
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  }
  return null;
}

// Trial guide iframe हमेशा के लिए छिपा दो (click intercept नहीं करेगा)
async function hideTrialGuide(page: Page) {
  await page.addStyleTag({
    content: `
      #mini-trial-guide-iframe,
      [data-test-id="mini-trial-guide-iframe"] { display: none !important; pointer-events: none !important; }
    `,
  });
}

// ---------- Test ----------

test('Line items: Custom Date आज की हो तो discount applied होना चाहिए', async ({ page }) => {
  test.setTimeout(300_000);

  await page.goto('https://app.hubspot.com/contacts/50777694/record/0-3/65949744539');

  const page1Promise = page.waitForEvent('popup');
  await page
    .locator('[data-test-id="associated-objects-card-content-0-1"] [data-test-id="card-footer-primary-action"]')
    .click();
  const page1 = await page1Promise;
  await page1.waitForLoadState('domcontentloaded');

  await page1.goto('https://app.hubspot.com/contacts/50777694/record/0-3/65949744539');
  await hideTrialGuide(page1);

  await page1.locator('[data-test-id="line-items-card-action:DEAL"]').click();
  await hideTrialGuide(page1); // navigation के बाद दोबारा, ताकि नया iframe भी छिपे

  // सिर्फ असली line-item rows (row-<number>) की IDs, कितनी भी हों
  const firstRow = page1.locator('[data-test-id^="row-"]').first();
  await expect(firstRow).toBeVisible();

  const rowIds: string[] = await page1
    .locator('[data-test-id^="row-"]')
    .evaluateAll(els =>
      els
        .map(e => e.getAttribute('data-test-id') || '')
        .filter(id => /^row-\d+$/.test(id))
    );

  console.log(`Total line items: ${rowIds.length} -> ${rowIds.join(', ')}`);
  expect(rowIds.length, 'कोई line item नहीं मिला').toBeGreaterThan(0);

  const today = todayISO();
  const results: string[] = [];

  for (let i = 0; i < rowIds.length; i++) {
    const lineNo = i + 1;
    // हर बार ID से row पकड़ो, index से नहीं (DOM बदलने पर भी सही row मिलेगी)
    const row = page1.locator(`[data-test-id="${rowIds[i]}"]`);
    await row.scrollIntoViewIfNeeded();
    await row.hover();

    const actionsBtn = row.locator('[data-test-id="library-item-dropdown-actions-btn"]');
    await actionsBtn.click({ timeout: 8_000 }).catch(async () => {
      await actionsBtn.click({ force: true }); // overlay अटकाए तो fallback
    });

    await page1.locator('[data-test-id="library-item-edit-btn"]').first().click({ timeout: 10_000 });

    const modal = page1.locator('[data-test-id="line-item-edit-modal-panel"]');
    await expect(modal).toBeVisible({ timeout: 10_000 });

    // ---- Custom Date ----
    const rawDate = (
      await page1.getByRole('textbox', { name: 'Custom Date' }).inputValue({ timeout: 5_000 }).catch(() => '')
    ).trim();
    const normalized = normalizeDate(rawDate);

    // ---- Discount ----
    const discountInput = page1.locator('[data-test-id="property-input-discount-percentage"]');
    let rawDiscount = '';
    if (await discountInput.count()) {
      rawDiscount = (await discountInput.first().inputValue().catch(() => '')).trim();
    }
    let discountValue = parseFloat(rawDiscount.replace(/[^0-9.]/g, '')) || 0;

    // Fallback: modal के text से "10% discount" जैसा कुछ ढूँढो
    if (!discountValue) {
      const modalText = await modal.innerText().catch(() => '');
      const m = modalText.match(/(\d+(?:\.\d+)?)\s*%\s*discount/i);
      if (m) discountValue = parseFloat(m[1]);
    }

    console.log(`Line ${lineNo} (${rowIds[i]}): date="${rawDate}" discount="${rawDiscount}" parsed=${discountValue}`);

    if (normalized === today) {
      const applied = discountValue > 0;
      results.push(
        `Line ${lineNo}: Custom Date=${rawDate} (आज) | Discount=${discountValue}% -> ${applied ? 'APPLIED ✅' : 'NOT APPLIED ❌'}`
      );
      expect.soft(
        applied,
        `Line ${lineNo}: Custom Date आज की (${rawDate}) है लेकिन discount applied नहीं है`
      ).toBeTruthy();
    } else {
      results.push(`Line ${lineNo}: Custom Date=${rawDate || 'N/A'} (आज की नहीं) -> skipped`);
    }

    // बिना save किए modal बंद
    await page1.locator('[data-test-id="cancel-product-btn"]').click();
    await expect(modal).toBeHidden({ timeout: 10_000 });
  }

  console.log('\n===== REPORT =====\n' + results.join('\n'));
});