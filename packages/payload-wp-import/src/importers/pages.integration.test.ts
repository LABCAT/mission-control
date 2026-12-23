import { pagesCollection } from '@mission-control/payload-jobs'
import { bootTestPayload, type TestHarness } from '@mission-control/payload-jobs/test'
import { featureBoxesBlock, heroBlock, richTextBlock } from '@mission-control/rocketship-payload/blocks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { MysqlReader } from '../mysql-reader'
import { runImport } from '../run-import'
import { createFixtureConnection, pageTables } from '../test/fixtures'
import { pagesImporter } from './pages'

/**
 * The pages importer against a real Payload with the real rocketship blocks. The unit tests use a
 * fake Payload, so they cannot see a block's own field validation (PJ-67 follow-up: legacy page
 * #1366, the home page, failed on the feature boxes' link labels).
 */
describe('pages import against Payload @S-261', () => {
  let harness: TestHarness
  const system = { overrideAccess: true } as const
  const blocks = [heroBlock(), featureBoxesBlock, richTextBlock]
  const blockSlugs = blocks.map((block) => block.slug)

  beforeAll(async () => {
    harness = await bootTestPayload({
      blocks,
      // The hero's image field needs a media collection; a plain one is enough here.
      collections: [pagesCollection({ blockSlugs, mediaSlug: null }), { slug: 'media', fields: [] }],
    })
  }, 120_000)

  afterAll(async () => {
    await harness?.destroy()
  })

  const doImport = () =>
    runImport({
      dryRun: false,
      importers: [pagesImporter({ blockSlugs })],
      payload: harness.payload as never,
      reader: new MysqlReader({ connect: async () => createFixtureConnection(pageTables as never), pageSize: 4 }),
      tenant: harness.tenantA.id,
    })

  it('imports the home page with its three feature boxes, with no link on any of them', async () => {
    const result = await doImport()

    expect(result.errors).toEqual([])
    expect(result.importers.pages).toMatchObject({ failed: 0 })

    const home = (
      await harness.payload.find({
        collection: 'pages' as never,
        depth: 0,
        limit: 1,
        where: { legacyId: { equals: 1366 } },
        ...system,
      })
    ).docs[0] as Record<string, any>
    const boxes = home.layout.find((block: { blockType: string }) => block.blockType === 'feature-boxes')

    expect(boxes.items.map((item: { title: string }) => item.title)).toEqual(['Search jobs', 'Employers', 'Job seekers'])
    expect(boxes.items.every((item: { link?: { href?: string; label?: string } }) => !item.link?.label && !item.link?.href)).toBe(true)
  })
})
