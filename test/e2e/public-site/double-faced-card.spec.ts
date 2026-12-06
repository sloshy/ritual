import { test, expect } from '../helpers/test'
import { mockPublicSiteDeckWithDoubleFacedCard } from '../helpers/mock-public-site'
import { enterEditMode } from '../helpers/list-ui'

// The synthetic deck has a double-faced card ("Werewolf Front // Werewolf Back",
// a Creature front with a Land back), a reversible printing ("Reversible Wurm",
// the same card on both sides) and a plain land ("Test Wastes").
const DFC = '.card-item[data-name="werewolf front // werewolf back"]'
const REVERSIBLE = '.card-item[data-name="reversible wurm"]'
const LAND = '.card-item[data-name="test wastes"]'

test.describe('Double-faced cards', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteDeckWithDoubleFacedCard(page)
    await page.goto('#/deck/test-dfc-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
  })

  test('groups a double-faced card by its front face (Creature, not Land)', async ({ page }) => {
    // Default group-by is 'type'. The DFC's front is a Creature, so it must land
    // in the Creature section even though its back face is a Land.
    await expect(page.locator(`[data-section="type:creature"] ${DFC}`)).toHaveCount(1)
    await expect(page.locator(`[data-section="type:land"] ${DFC}`)).toHaveCount(0)
    // The genuinely-land card stays in the Land section.
    await expect(page.locator(`[data-section="type:land"] ${LAND}`)).toHaveCount(1)
  })

  test('flip button toggles the face in place in binder view', async ({ page }) => {
    const dfc = page.locator(DFC)
    const flipBtn = dfc.locator('.card-flip-btn')
    const flipWrap = dfc.locator('.card-flip')

    await expect(flipBtn).toHaveCount(1)
    await expect(flipWrap).not.toHaveClass(/flipped/)

    // The two faces carry the distinct front/back images (guards against a
    // front/back transposition that the class toggle alone would not catch).
    await expect(dfc.locator('.card-flip-front')).toHaveAttribute('src', /dfc-front\.svg/)
    await expect(dfc.locator('.card-flip-back')).toHaveAttribute('src', /dfc-back\.svg/)

    await dfc.locator('.card-binder').hover()
    await flipBtn.click()
    await expect(flipWrap).toHaveClass(/flipped/)

    // Pressing again on the back flips it back to the front.
    await flipBtn.click()
    await expect(flipWrap).not.toHaveClass(/flipped/)
  })

  test('a flipped card stays flipped when another card is edited', async ({ page }) => {
    await enterEditMode(page)
    const dfc = page.locator(DFC)
    await dfc.locator('.card-binder').hover()
    await dfc.locator('.card-flip-btn').click()
    await expect(dfc.locator('.card-flip')).toHaveClass(/flipped/)

    const land = page.locator(LAND)
    await land.hover()
    await land.locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(dfc.locator('.card-flip')).toHaveClass(/flipped/)
  })

  test('flip button only appears on double-faced cards', async ({ page }) => {
    // The plain land is single-faced and gets no flip button.
    await expect(page.locator(`${LAND} .card-flip-btn`)).toHaveCount(0)
    // ...and it has no flip wrapper, just a plain image.
    await expect(page.locator(`${LAND} .card-flip`)).toHaveCount(0)
  })

  test('modal flip button animates the face via the rotateY flip container', async ({ page }) => {
    // Open the detail modal for the DFC.
    await page.locator(DFC).locator('.card-binder').click()
    const modal = page.locator('.card-modal')
    await expect(modal).toBeVisible({ timeout: 5000 })

    // The modal renders the animated flip container (not a plain swapped <img>),
    // with both faces mounted carrying the distinct front/back images.
    const flipWrap = modal.locator('.card-modal-flip')
    await expect(flipWrap).toHaveCount(1)
    await expect(flipWrap).not.toHaveClass(/flipped/)
    await expect(flipWrap.locator('img').first()).toHaveAttribute('src', /dfc-front\.svg/)
    await expect(flipWrap.locator('.card-modal-flip-back')).toHaveAttribute('src', /dfc-back\.svg/)

    // Pressing flip rotates to the back, and again returns to the front — the
    // class toggle is what drives the CSS rotateY transition.
    await modal.locator('.flip-btn').click()
    await expect(flipWrap).toHaveClass(/flipped/)
    await modal.locator('.flip-btn').click()
    await expect(flipWrap).not.toHaveClass(/flipped/)
  })

  test('a reversible printing flips to its back but reads as one card in the modal', async ({
    page,
  }) => {
    await page.locator(REVERSIBLE).locator('.card-binder').click()
    const modal = page.locator('.card-modal')
    await expect(modal).toBeVisible({ timeout: 5000 })

    // Both sides stay a real flip, each with its own art…
    const flipWrap = modal.locator('.card-modal-flip')
    await expect(flipWrap.locator('.card-modal-flip-back')).toHaveAttribute('src', /wurm-back\.svg/)
    await modal.locator('.flip-btn').click()
    await expect(flipWrap).toHaveClass(/flipped/)

    // …while the identical faces' text is shown once, not doubled.
    await expect(modal.locator('.modal-mana-cost')).toHaveText('{4}{G}')
    await expect(modal.locator('.modal-oracle-text .dfc-separator')).toHaveCount(0)
    await expect(modal.locator('.modal-oracle-text')).toContainText('Trample.')
  })

  test("a two-card double-faced printing still shows both faces' text", async ({ page }) => {
    await page.locator(DFC).locator('.card-binder').click()
    const oracle = page.locator('.card-modal .modal-oracle-text')
    await expect(oracle.locator('.dfc-separator')).toHaveCount(1)
    await expect(oracle).toContainText('Front face.')
    await expect(oracle).toContainText('Back face.')
  })

  test('flip button is absent in list view but present in stack view', async ({ page }) => {
    await page.locator('[data-view="list"]').click()
    await expect(page.locator('.card-flip-btn')).toHaveCount(0)

    await page.locator('[data-view="stack"]').click()
    const dfc = page.locator(DFC)
    await dfc.locator('.card-overlap').hover()
    const flipBtn = dfc.locator('.card-flip-btn')
    await expect(flipBtn).toHaveCount(1)
    await flipBtn.click()
    await expect(dfc.locator('.card-flip')).toHaveClass(/flipped/)
  })
})
