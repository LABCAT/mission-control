import { crc32 } from 'node:zlib'

import { payloadJobs } from '@mission-control/payload-jobs'
import { payloadJobsAlerts } from '@mission-control/payload-jobs-alerts'
import { payloadJobsXero } from '@mission-control/payload-jobs-xero'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { formBuilderPlugin } from '@payloadcms/plugin-form-builder'
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import { r2Storage } from '@payloadcms/storage-r2'
import { buildConfig, getPayload, type Payload } from 'payload'
import sharp from 'sharp'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { formBuilderOptions } from './forms'
import { Documents, DOCUMENT_MAX_BYTES } from './collections/Documents'
import { Folders } from './collections/Folders'
import { SiteKeys } from './collections/SiteKeys'
import { Tags } from './collections/Tags'
import { Tenants } from './collections/Tenants'
import { Users } from './collections/Users'
import { createMediaTransformers, mediaVariants } from './media'
import { mediaCollection } from './media-collection'
import { backfillMediaVariants, mediaBackfillEndpoint } from './media-backfill'
import { resumeImages, type ImagesLike } from './media-images'
import { multiTenantOptions } from './tenancy'

const databaseUrl = process.env.TEST_DATABASE_URL

// wrangler's local miniflare R2 stands in for the production `MEDIA` bucket.
let platform: PlatformProxy<{ MEDIA: R2Bucket }>
let bucket: R2Bucket
let payload: Payload
let workerPayload: Payload
// The Worker config reads its Images binding through this, so a test can swap or remove it.
let currentImages: ImagesLike | undefined

type Actor = { collection: 'users'; id: number; role: 'super-admin' | 'user'; tenants: unknown[] }
let tenantA: { id: number }
let tenantB: { id: number }
let superAdmin: Actor
let adminA: Actor
let editorA: Actor
let employerA: Actor
let adminB: Actor
let orgOne: { id: number }
let orgTwo: { id: number }
let employerOne: Actor & { organisation: number }
let employerTwo: Actor & { organisation: number }

const png = (width: number, height: number) =>
  sharp({ create: { background: '#336699', channels: 3, height, width } }).png().toBuffer()

const file = (data: Buffer, name: string, mimetype: string) => ({
  data,
  mimetype,
  name,
  size: data.length,
})

const uploadMedia = async (user: Actor | undefined, tenant: number, name: string, data: Buffer) =>
  payload.create({
    collection: 'media',
    data: { alt: name, tenant },
    file: file(data, name, 'image/png'),
    overrideAccess: false,
    user: user as never,
  })

/** Payload validates PDF structure: a header, an xref table and an EOF marker. */
const pdf = (size = 128) => {
  const head = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n')
  const tail = Buffer.from('xref\n0 1\ntrailer\n<<>>\nstartxref\n0\n%%EOF\n')

  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length - tail.length), 0x20), tail])
}

/** A stored (uncompressed) zip with the entries Word writes, so it is sniffed as DOCX. */
const docx = () => {
  const entries = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0

  for (const name of entries) {
    const nameBuf = Buffer.from(name)
    const body = Buffer.from(
      name === '[Content_Types].xml'
        ? '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
        : '<x/>',
    )
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt32LE(crc32(body), 14)
    header.writeUInt32LE(body.length, 18)
    header.writeUInt32LE(body.length, 22)
    header.writeUInt16LE(nameBuf.length, 26)
    const entry = Buffer.concat([header, nameBuf, body])
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(20, 4)
    dir.writeUInt16LE(20, 6)
    dir.writeUInt32LE(crc32(body), 16)
    dir.writeUInt32LE(body.length, 20)
    dir.writeUInt32LE(body.length, 24)
    dir.writeUInt16LE(nameBuf.length, 28)
    dir.writeUInt32LE(offset, 42)
    central.push(Buffer.concat([dir, nameBuf]))
    parts.push(entry)
    offset += entry.length
  }

  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)

  return Buffer.concat([...parts, centralBuf, end])
}

/** Legacy Word files are OLE compound documents. */
const doc = () =>
  Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.alloc(504, 0),
  ])

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const uploadDocument = async (
  user: Actor | undefined,
  tenant: number,
  name: string,
  data: Buffer,
  mimetype = 'application/pdf',
) =>
  payload.create({
    collection: 'documents',
    data: { tenant, title: name },
    file: file(data, name, mimetype),
    overrideAccess: false,
    user: user as never,
  })


/**
 * A stand-in for the `IMAGES` binding, backed by sharp. It records what is asked of it so a test
 * can count the unique transformations (a width; format is not part of what Cloudflare bills).
 */
const fakeImages = () => {
  const mode = { fail: false, limitAfter: Infinity, rotate: false }
  const calls = { info: 0, transforms: [] as { format: string; width: number }[] }
  const read = async (stream: ReadableStream<Uint8Array>) => Buffer.from(await new Response(stream).arrayBuffer())
  const images = {
    info: async (stream: ReadableStream<Uint8Array>) => {
      calls.info++
      const meta = await sharp(await read(stream)).metadata()
      return { fileSize: 0, format: `image/${meta.format}`, height: meta.height, width: meta.width }
    },
    input: (stream: ReadableStream<Uint8Array>) => {
      let width = 0
      const handle = {
        output: async ({ format }: { format: string }) => {
          if (calls.transforms.length >= mode.limitAfter) {
            throw Object.assign(new Error('Images transformation limit reached'), { code: 9422 })
          }
          if (mode.fail) throw Object.assign(new Error('cannot decode'), { code: 9412 })
          calls.transforms.push({ format, width })
          // `rotate` stands in for a sideways phone photo: the binding applies the EXIF orientation,
          // so the output has the source's width and height swapped.
          const base = sharp(await read(stream))
          const out = await (mode.rotate ? base.rotate(90) : base)
            .resize({ width, withoutEnlargement: true })
            .toFormat(format.slice('image/'.length) as 'avif' | 'webp')
            .toBuffer()

          return { contentType: () => format, response: () => new Response(new Uint8Array(out)) }
        },
        transform: (options: { width?: number }) => {
          width = options.width ?? 0

          return handle
        },
      }

      return handle
    },
  }

  return { calls, images: images as unknown as ImagesLike, mode }
}

// Unique per run so rows left by an aborted run can't match.
const LEGACY_ID = Math.floor(Date.now() / 1000)

const objectKeys = async () => (await bucket.list()).objects.map((object) => object.key)

/** R2 keys are `<objectKey>/<filename>`: each upload gets its own folder, so names never collide. */
const keyOf = (doc: Record<string, any>, filename: string = doc.filename) =>
  `${doc._objectKey}/${filename}`

describe.skipIf(!databaseUrl)('media and documents (R2, tenant scoped)', () => {
  beforeAll(async () => {
    // `persist: false` keeps the bucket in memory, so runs never touch .wrangler state.
    platform = await getPlatformProxy<{ MEDIA: R2Bucket }>({
      configPath: new URL('../wrangler.jsonc', import.meta.url).pathname,
      persist: false,
    })
    bucket = platform.env.MEDIA

    const makeConfig = async (isWorkers: boolean) =>
      buildConfig({
        admin: { user: 'users' },
        auth: { passwordHashIterations: 100000 },
        collections: [
          Users,
          mediaCollection({ bucket: () => bucket, images: () => currentImages }),
          Folders,
          Tags,
          Tenants,
          SiteKeys,
          Documents,
        ],
        editor: lexicalEditor(), // the form builder's confirmation message is rich text
        // A private schema, so pushing these tables never races other suites on the shared database.
        db: postgresAdapter({
          pool: { connectionString: databaseUrl, max: 10 },
          push: true,
          schemaName: 'media_test',
        }),
        plugins: [
          payloadJobs({ tenancy: 'multi' }),
          payloadJobsAlerts(), // mission-control: add-on (PJ-115); multiTenantOptions lists its collection
          payloadJobsXero(), // mission-control: add-on (PJ-57); multiTenantOptions lists its collections
          formBuilderPlugin(formBuilderOptions()), // mission-control: multiTenantOptions scopes its collections (PJ-102)
          multiTenantPlugin(multiTenantOptions),
        ],
        secret: 'test-secret',
        storage: [r2Storage({ bucket, collections: { documents: true, media: true } })],
        upload: { transformers: await createMediaTransformers(isWorkers, () => currentImages) },
      })
    payload = await getPayload({ config: await makeConfig(false), key: 'media-test' })

    // The production Worker's config: same schema, but no resizing (see createMediaTransformers).
    workerPayload = await getPayload({
      config: await makeConfig(true),
      key: 'media-test-worker',
    })

    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const tenant = async (slug: string) =>
      (await payload.create({
        collection: 'tenants',
        data: {
          adminEmail: `admin@${slug}.example.invalid`,
          currency: 'VUV',
          currencyMinorUnits: 0,
          defaultLocale: 'en',
          emailFromAddress: `noreply@${slug}.example.invalid`,
          emailFromName: slug,
          locales: [{ locale: 'en' }],
          name: slug,
          slug: `${slug}-${run}`,
          taxLabel: 'VAT',
          timezone: 'Pacific/Efate',
        } as never,
        overrideAccess: true,
      })) as unknown as { id: number }
    tenantA = await tenant('a')
    tenantB = await tenant('b')

    const user = async (name: string, role: 'super-admin' | 'user', tenants: unknown[]) => {
      const doc = await payload.create({
        collection: 'users',
        data: { email: `${name}-${run}@example.invalid`, password: 'test-password', role, tenants } as never,
        overrideAccess: true,
      })
      return { collection: 'users' as const, id: doc.id as number, role, tenants }
    }
    superAdmin = await user('super', 'super-admin', [])
    adminA = await user('admin-a', 'user', [{ role: 'tenant-admin', tenant: tenantA.id }])
    editorA = await user('editor-a', 'user', [{ role: 'editor', tenant: tenantA.id }])
    employerA = await user('employer-a', 'user', [{ role: 'employer', tenant: tenantA.id }])
    adminB = await user('admin-b', 'user', [{ role: 'tenant-admin', tenant: tenantB.id }])

    const organisation = async (slug: string) =>
      (await payload.create({
        collection: 'organisations',
        data: { name: slug, slug: `${slug}-${run}`, tenant: tenantA.id } as never,
        overrideAccess: true,
      })) as unknown as { id: number }
    orgOne = await organisation('org-one')
    orgTwo = await organisation('org-two')
    const employer = async (name: string, org: { id: number }) => {
      const doc = await payload.create({
        collection: 'users',
        data: {
          email: `${name}-${run}@example.invalid`,
          organisation: org.id,
          password: 'test-password',
          role: 'user',
          tenants: [{ role: 'employer', tenant: tenantA.id }],
        } as never,
        overrideAccess: true,
      })
      return {
        collection: 'users' as const,
        id: doc.id as number,
        organisation: org.id,
        role: 'user' as const,
        tenants: [{ role: 'employer', tenant: tenantA.id }],
      }
    }
    employerOne = await employer('employer-one', orgOne)
    employerTwo = await employer('employer-two', orgTwo)
  }, 120_000)

  afterAll(async () => {
    if (payload && tenantA && tenantB) {
      const where = { tenant: { in: [tenantA.id, tenantB.id] } }
      for (const collection of ['media', 'documents'] as const) {
        await payload.delete({ collection, overrideAccess: true, where })
      }
      await payload.delete({
        collection: 'users',
        // mission-control: users are never hard-deleted in production (PJ-89); teardown is the
        // escape hatch the plugin's guard allows.
        context: { payloadJobsPurge: true },
        overrideAccess: true,
        where: { id: { in: [superAdmin, adminA, editorA, employerA, adminB].map((u) => u?.id) } },
      })
      await payload.delete({ collection: 'tenants', overrideAccess: true, where: { id: { in: [tenantA.id, tenantB.id] } } })
    }
    await workerPayload?.destroy()
    await payload?.destroy()
    await platform?.dispose()
  })

  describe('media', () => {
    it('stores the original and every variant in R2', async () => {
      const doc = (await uploadMedia(adminA, tenantA.id, 'hero.png', await png(2000, 1500))) as Record<
        string,
        any
      >

      const keys = await objectKeys()
      expect(keys).toContain(keyOf(doc))
      expect(mediaVariants.map((variant) => variant.name)).toHaveLength(8)

      for (const width of [320, 640, 960, 1280]) {
        for (const format of ['avif', 'webp']) {
          const variant = doc.variants[`w${width}-${format}`]
          expect(variant.width).toBe(width)
          expect(variant.mimeType).toBe(`image/${format}`)
          expect(keys).toContain(keyOf(doc, variant.filename))
        }
      }
    })

    it('never enlarges an image smaller than a variant', async () => {
      const doc = (await uploadMedia(adminA, tenantA.id, 'small.png', await png(500, 300))) as Record<
        string,
        any
      >

      expect(doc.variants['w320-webp'].width).toBe(320)
      for (const name of ['w640', 'w960', 'w1280']) {
        expect(doc.variants[`${name}-webp`].width).toBeLessThanOrEqual(500)
      }
    })

    it('deletes the original and variants from R2 with the document', async () => {
      const doc = (await uploadMedia(adminA, tenantA.id, 'temp.png', await png(1000, 800))) as Record<
        string,
        any
      >
      const names = [keyOf(doc), keyOf(doc, doc.variants['w320-avif'].filename)]
      expect(await objectKeys()).toEqual(expect.arrayContaining(names))

      await payload.delete({ collection: 'media', id: doc.id, overrideAccess: false, user: adminA as never })

      const remaining = await objectKeys()
      for (const name of names) expect(remaining).not.toContain(name)
    })

    it('rejects non-image uploads', async () => {
      await expect(
        payload.create({
          collection: 'media',
          data: { alt: 'doc', tenant: tenantA.id },
          file: file(pdf(), 'cv.pdf', 'application/pdf'),
          overrideAccess: false,
          user: adminA as never,
        }),
      ).rejects.toThrow()
    })

    it('keeps logos and covers public: anyone reads them, only staff and employers write @S-138', async () => {
      const doc = await uploadMedia(adminA, tenantA.id, 'logo.png', await png(300, 300))

      const anonymous = await payload.find({ collection: 'media', overrideAccess: false })
      expect(anonymous.docs.map((d) => d.id)).toContain(doc.id)
      await expect(
        payload.update({ collection: 'media', data: { alt: 'x' }, id: doc.id, overrideAccess: false }),
      ).rejects.toThrow()
    })

    it('adds an indexed numeric legacyId', async () => {
      const doc = await payload.create({
        collection: 'media',
        data: { alt: 'legacy', legacyId: LEGACY_ID, tenant: tenantA.id },
        file: file(await png(400, 400), 'legacy.png', 'image/png'),
        overrideAccess: false,
        user: adminA as never,
      })
      const found = await payload.find({
        collection: 'media',
        overrideAccess: true,
        where: { legacyId: { equals: LEGACY_ID } },
      })

      expect(found.docs.map((d) => d.id)).toEqual([doc.id])
    })

    it('scopes writes to the user’s tenants', async () => {
      const png1 = await png(400, 400)

      await expect(uploadMedia(adminB, tenantA.id, 'x.png', png1)).rejects.toThrow()
      await expect(uploadMedia(undefined, tenantA.id, 'y.png', png1)).rejects.toThrow()
      await expect(uploadMedia(editorA, tenantA.id, 'editor.png', png1)).resolves.toBeTruthy()
      await expect(uploadMedia(employerA, tenantA.id, 'employer.png', png1)).resolves.toBeTruthy()
    })

    it('blocks another tenant’s admin from updating or deleting media', async () => {
      const doc = await uploadMedia(adminA, tenantA.id, 'guarded.png', await png(400, 400))

      await expect(
        payload.update({
          collection: 'media',
          data: { alt: 'hijacked' },
          id: doc.id,
          overrideAccess: false,
          user: adminB as never,
        }),
      ).rejects.toThrow()
      await expect(
        payload.delete({ collection: 'media', id: doc.id, overrideAccess: false, user: adminB as never }),
      ).rejects.toThrow()
    })

    it('lets only the owning organisation, staff and super admins update or delete media @S-398', async () => {
      const png1 = await png(300, 300)
      const mine = (await uploadMedia(employerOne, tenantA.id, 'own.png', png1)) as Record<string, any>
      const update = (user: Actor, id: number) =>
        payload.update({ collection: 'media', data: { alt: 'changed' }, id, overrideAccess: false, user: user as never })
      const remove = (user: Actor, id: number) =>
        payload.delete({ collection: 'media', id, overrideAccess: false, user: user as never })

      // The upload is owned by the uploader's organisation, whatever the request said.
      expect(typeof mine.organisation === 'object' ? mine.organisation.id : mine.organisation).toBe(orgOne.id)

      // Another organisation's employer in the same tenant is refused.
      await expect(update(employerTwo, mine.id)).rejects.toThrow()
      await expect(remove(employerTwo, mine.id)).rejects.toThrow()
      // and cannot take ownership by uploading with someone else's organisation.
      const spoof = (await payload.create({
        collection: 'media',
        data: { alt: 'spoof', organisation: orgOne.id, tenant: tenantA.id },
        file: file(png1, 'spoof.png', 'image/png'),
        overrideAccess: false,
        user: employerTwo as never,
      })) as Record<string, any>
      expect(typeof spoof.organisation === 'object' ? spoof.organisation.id : spoof.organisation).toBe(orgTwo.id)

      // The owner, staff of the tenant and super admins may.
      await expect(update(employerOne, mine.id)).resolves.toBeTruthy()
      await expect(update(editorA, mine.id)).resolves.toBeTruthy()
      await expect(update(adminA, mine.id)).resolves.toBeTruthy()
      await expect(update(superAdmin, mine.id)).resolves.toBeTruthy()
      // The owner cannot hand the file to another organisation: the field is staff-only.
      const handed = (await payload.update({
        collection: 'media',
        data: { organisation: orgTwo.id },
        id: mine.id,
        overrideAccess: false,
        user: employerOne as never,
      })) as Record<string, any>
      expect(typeof handed.organisation === 'object' ? handed.organisation.id : handed.organisation).toBe(orgOne.id)
      await expect(remove(employerOne, mine.id)).resolves.toBeTruthy()
    })

    it('binds ownership to the tenant where the user is an employer @S-398', async () => {
      const png1 = await png(300, 300)
      const run = Date.now().toString(36)
      // Employer of orgOne in tenant A, but only a seeker in tenant B (a stale organisation link).
      const stale = await payload.create({
        collection: 'users',
        data: {
          email: `stale-${run}@example.invalid`,
          organisation: orgOne.id,
          password: 'test-password',
          role: 'user',
          tenants: [
            { role: 'seeker', tenant: tenantA.id },
            { role: 'editor', tenant: tenantB.id },
          ],
        } as never,
        overrideAccess: true,
      })
      const staleUser = {
        collection: 'users' as const,
        id: stale.id as number,
        organisation: orgOne.id,
        role: 'user' as const,
        tenants: [
          { role: 'seeker', tenant: tenantA.id },
          { role: 'editor', tenant: tenantB.id },
        ],
      }
      const theirs = (await uploadMedia(employerOne, tenantA.id, 'theirs.png', png1)) as Record<string, any>

      // Not an employer in tenant A: cannot touch orgOne's file there.
      await expect(
        payload.update({ collection: 'media', data: { alt: 'x' }, id: theirs.id, overrideAccess: false, user: staleUser as never }),
      ).rejects.toThrow()
      await expect(
        payload.delete({ collection: 'media', id: theirs.id, overrideAccess: false, user: staleUser as never }),
      ).rejects.toThrow()

      // An upload where the user is staff but has no employer role is never stamped with a
      // foreign organisation; an employer uploading into another tenant is refused or ownerless.
      const stamped = (await uploadMedia(employerOne, tenantA.id, 'stamped.png', png1)) as Record<string, any>
      expect(typeof stamped.organisation === 'object' ? stamped.organisation.id : stamped.organisation).toBe(orgOne.id)
      const inB = (await payload
        .create({
          collection: 'media',
          data: { alt: 'b', tenant: tenantB.id },
          file: file(png1, 'inb.png', 'image/png'),
          overrideAccess: false,
          user: staleUser as never,
        })
        .catch(() => null)) as Record<string, any> | null
      if (inB) expect(inB.organisation ?? null).toBeNull()
    })

    it('lets only staff of the file’s own tenant change its owner @S-398', async () => {
      const mixed = await payload.create({
        collection: 'users',
        data: {
          email: `mixed-${Date.now().toString(36)}@example.invalid`,
          organisation: orgOne.id,
          password: 'test-password',
          role: 'user',
          tenants: [
            { role: 'employer', tenant: tenantA.id },
            { role: 'editor', tenant: tenantB.id },
          ],
        } as never,
        overrideAccess: true,
      })
      const mixedUser = {
        collection: 'users' as const,
        id: mixed.id as number,
        organisation: orgOne.id,
        role: 'user' as const,
        tenants: [
          { role: 'employer', tenant: tenantA.id },
          { role: 'editor', tenant: tenantB.id },
        ],
      }
      const owned = (await uploadMedia(employerOne, tenantA.id, 'reassign.png', await png(300, 300))) as Record<string, any>
      const ownerOf = (doc: Record<string, any>) =>
        typeof doc.organisation === 'object' ? doc.organisation?.id : doc.organisation
      const reassign = (user: Actor) =>
        payload.update({
          collection: 'media',
          data: { organisation: orgTwo.id },
          id: owned.id,
          overrideAccess: false,
          user: user as never,
        }) as Promise<Record<string, any>>

      // Staff on another site does not make the employer staff here: the owner stays orgOne.
      expect(ownerOf(await reassign(mixedUser))).toBe(orgOne.id)
      // Staff of the file's own tenant can reassign.
      expect(ownerOf(await reassign(editorA))).toBe(orgTwo.id)
    })

    it('leaves media with no owner editable by staff only @S-398', async () => {
      const legacy = await payload.create({
        collection: 'media',
        data: { alt: 'legacy logo', tenant: tenantA.id },
        file: file(await png(300, 300), 'ownerless.png', 'image/png'),
        overrideAccess: true,
      })
      const update = (user: Actor) =>
        payload.update({ collection: 'media', data: { alt: 'x' }, id: legacy.id, overrideAccess: false, user: user as never })

      await expect(update(employerOne)).rejects.toThrow()
      await expect(update(employerTwo)).rejects.toThrow()
      await expect(update(editorA)).resolves.toBeTruthy()
      await expect(
        payload.delete({ collection: 'media', id: legacy.id, overrideAccess: false, user: employerOne as never }),
      ).rejects.toThrow()
      await expect(
        payload.delete({ collection: 'media', id: legacy.id, overrideAccess: false, user: adminA as never }),
      ).resolves.toBeTruthy()
    })

    it('falls back to the original when an image has no variants (Worker uploads)', async () => {
      const doc = (await workerPayload.create({
        collection: 'media',
        data: { alt: 'no variants', tenant: tenantA.id },
        file: file(await png(1600, 900), 'plain.png', 'image/png'),
        overrideAccess: true,
      })) as Record<string, any>

      // Sites render `url`; with no variants it must still point at the original.
      expect(doc.url).toBe(`/api/media/file/${doc.filename}`)
      expect(doc.width).toBe(1600)
      expect(await objectKeys()).toContain(keyOf(doc))
      for (const variant of mediaVariants) {
        expect(doc.variants[variant.name].url ?? null).toBeNull()
        expect(doc.variants[variant.name].filename ?? null).toBeNull()
      }
    })

    it('stays publicly readable', async () => {
      const { docs } = await payload.find({ collection: 'media', overrideAccess: false })

      expect(docs.length).toBeGreaterThan(0)
    })
  })


  describe('image variants from the Images binding (PJ-85)', () => {
    const upload = (name: string, data: Buffer, p: Payload = workerPayload) =>
      p.create({
        collection: 'media',
        data: { alt: name, tenant: tenantA.id },
        file: file(data, name, 'image/png'),
        overrideAccess: true,
      }) as Promise<Record<string, any>>
    const names = ['w320', 'w640', 'w960', 'w1280'].flatMap((w) => [`${w}-avif`, `${w}-webp`])

    it('stores the original and 4 widths as AVIF and WebP in R2, never enlarging @S-405', async () => {
      const fake = fakeImages()
      currentImages = fake.images
      const doc = await upload('wide.png', await png(2000, 1500))

      const keys = await objectKeys()
      expect(keys).toContain(keyOf(doc))
      for (const name of names) {
        const variant = doc.variants[name]
        expect(variant.width).toBe(Number(name.slice(1, name.indexOf('-'))))
        expect(variant.mimeType).toBe(`image/${name.slice(name.indexOf('-') + 1)}`)
        expect(keys).toContain(keyOf(doc, variant.filename))
      }
      // Four unique transformations (a width each); AVIF and WebP of one width are one billed.
      expect(new Set(fake.calls.transforms.map((t) => t.width)).size).toBe(4)

      // A small image is converted once, at its own width, and its sizes share that file.
      const small = fakeImages()
      currentImages = small.images
      const little = await upload('little.png', await png(500, 300))
      // 320 is its own size, and every wider name is the image itself: two billed, not four.
      expect(new Set(small.calls.transforms.map((t) => t.width))).toEqual(new Set([320, 500]))
      expect(little.variants['w1280-webp'].width).toBe(500)
      expect(little.variants['w640-webp'].filename).toBe(little.variants['w1280-webp'].filename)
    })

    it('records each variant’s real size when the binding turns a sideways photo upright @S-405', async () => {
      const fake = fakeImages()
      fake.mode.rotate = true
      currentImages = fake.images
      // 1600 wide, 800 tall as stored; the binding makes it 800 wide, 1600 tall.
      const doc = await upload('sideways.png', await png(1600, 800))

      const variant = doc.variants['w640-webp']
      const real = await sharp(Buffer.from(await (await bucket.get(keyOf(doc, variant.filename)))!.arrayBuffer() as ArrayBuffer)).metadata()
      expect({ height: variant.height, width: variant.width }).toEqual({ height: real.height, width: real.width })
      expect(variant.height).toBeGreaterThan(variant.width)
    })

    it('keeps the original and succeeds when the binding is missing, fails or the limit is used up @S-405', async () => {
      // Missing binding.
      currentImages = undefined
      const missing = await upload('missing.png', await png(900, 600))
      expect(await objectKeys()).toContain(keyOf(missing))
      expect(missing.width).toBe(900)
      expect(missing.variants['w320-webp'].filename ?? null).toBeNull()

      // A conversion that fails.
      const broken = fakeImages()
      broken.mode.fail = true
      currentImages = broken.images
      const failed = await upload('failed.png', await png(900, 600))
      expect(await objectKeys()).toContain(keyOf(failed))
      expect(failed.variants['w320-webp'].filename ?? null).toBeNull()

      // The free limit: the upload still works, and later uploads stop calling the binding.
      resumeImages()
      const spent = fakeImages()
      spent.mode.limitAfter = 0
      currentImages = spent.images
      const first = await upload('limit-1.png', await png(900, 600))
      expect(await objectKeys()).toContain(keyOf(first))
      expect(first.variants['w320-webp'].filename ?? null).toBeNull()
      const infoCalls = spent.calls.info
      await upload('limit-2.png', await png(900, 600))
      expect(spent.calls.info).toBe(infoCalls)
      resumeImages()
    })

    it('deletes the original and every variant with the document @S-405', async () => {
      currentImages = fakeImages().images
      const doc = await upload('goner.png', await png(1400, 900))
      const owned = [keyOf(doc), ...names.map((name) => keyOf(doc, doc.variants[name].filename))]
      expect(await objectKeys()).toEqual(expect.arrayContaining(owned))

      await workerPayload.delete({ collection: 'media', id: doc.id, overrideAccess: true })

      const left = await objectKeys()
      for (const key of owned) expect(left).not.toContain(key)
    })

    it('removes the old original and variants when a file is replaced, with or without the binding @S-405', async () => {
      currentImages = fakeImages().images
      const doc = await upload('replace-me.png', await png(1400, 900))
      const before = [keyOf(doc), ...names.map((name) => keyOf(doc, doc.variants[name].filename))]

      const replaced = (await workerPayload.update({
        collection: 'media',
        data: {},
        file: file(await png(1000, 700), 'replacement.png', 'image/png'),
        id: doc.id,
        overrideAccess: true,
      })) as Record<string, any>
      // Payload removes the replaced files once the update has committed.
      await vi.waitFor(async () => {
        const left = await objectKeys()
        expect(before.map((key, i) => (left.includes(key) ? i : -1)).filter((i) => i >= 0)).toEqual([])
      }, { timeout: 5000 })
      const afterReplace = await objectKeys()
      expect(afterReplace).toContain(keyOf(replaced))
      expect(replaced.width).toBe(1000)
      for (const name of names) expect(afterReplace).toContain(keyOf(replaced, replaced.variants[name].filename))

      // Replaced while the binding is missing: the old variants must not linger or be listed.
      currentImages = undefined
      const plain = (await workerPayload.update({
        collection: 'media',
        data: {},
        file: file(await png(800, 500), 'plain-again.png', 'image/png'),
        id: doc.id,
        overrideAccess: true,
      })) as Record<string, any>
      await vi.waitFor(async () => {
        const now = await objectKeys()
        for (const name of names) expect(now).not.toContain(keyOf(replaced, replaced.variants[name].filename))
        expect(now).not.toContain(keyOf(replaced))
      }, { timeout: 5000 })
      for (const name of names) expect(plain.variants[name].filename ?? null).toBeNull()
      expect(await objectKeys()).toContain(keyOf(plain))
    })

    describe('backfill', () => {
      /** An imported file: the bytes are in R2 under the plain filename, with no `_objectKey`. */
      const imported = async (name: string, data: Buffer) => {
        await bucket.put(name, data, { httpMetadata: { contentType: 'image/png' } })

        return (await payload.db.create({
          collection: 'media',
          data: { alt: name, filename: name, filesize: data.length, mimeType: 'image/png', tenant: tenantA.id },
        })) as Record<string, any>
      }
      const run = (options: Partial<Parameters<typeof backfillMediaVariants>[0]> & { images: ImagesLike }) =>
        backfillMediaVariants({ bucket, payload: workerPayload, ...options })

      it('fills in variants for imported images in batches and is safe to re-run @S-406', async () => {
        const wide = await imported(`backfill-a-${LEGACY_ID}.png`, await png(1500, 1000))
        const narrow = await imported(`backfill-b-${LEGACY_ID}.png`, await png(400, 300))
        const fake = fakeImages()

        // Dry run: counts, no binding calls.
        const dry = await run({ after: wide.id - 1, dryRun: true, images: fake.images })
        expect(dry.pending!.images).toBeGreaterThanOrEqual(2)
        expect(fake.calls.info).toBe(0)

        // One image at a time, following the cursor.
        const first = await run({ after: wide.id - 1, images: fake.images, limit: 1 })
        expect(first.converted).toBe(1)
        expect(first.nextCursor).toBe(wide.id)
        const doc = (await payload.findByID({ collection: 'media', id: wide.id, overrideAccess: true })) as Record<string, any>
        const keys = await objectKeys()
        expect(doc.width).toBe(1500)
        for (const name of names) {
          expect(doc.variants[name].filename).toMatch(/-\d+x\d+\.(avif|webp)$/)
          expect(keys).toContain(doc.variants[name].filename) // no _objectKey: the bare filename
        }
        expect(keys).toContain(wide.filename)

        const second = await run({ after: first.nextCursor as number, images: fake.images, limit: 1 })
        expect(second.converted).toBe(1)
        const small = (await payload.findByID({ collection: 'media', id: narrow.id, overrideAccess: true })) as Record<string, any>
        expect(small.variants['w1280-webp'].width).toBe(400) // never enlarged

        // Re-run from the start: nothing left to convert for these, no new transformations.
        const used = fake.calls.transforms.length
        const again = await run({ after: wide.id - 1, images: fake.images, limit: 5 })
        expect(again.converted).toBe(0)
        expect(fake.calls.transforms.length).toBe(used)
        expect(again.done).toBe(true)

        // Deleting a backfilled image removes the variants the backfill wrote.
        const owned = names.map((name) => doc.variants[name].filename as string)
        await payload.delete({ collection: 'media', id: wide.id, overrideAccess: true })
        const left = await objectKeys()
        for (const key of [wide.filename, ...owned]) expect(left).not.toContain(key)
      })

      it('stops at the free limit without losing its place, then finishes later @S-406', async () => {
        const one = await imported(`backfill-limit-${LEGACY_ID}.png`, await png(1500, 1000))
        const fake = fakeImages()
        fake.mode.limitAfter = 0

        const stopped = await run({ after: one.id - 1, images: fake.images, limit: 1 })
        expect(stopped.limitReached).toBe(true)
        expect(stopped.done).toBe(false)
        expect(stopped.nextCursor).toBe(one.id - 1)
        expect(stopped.converted).toBe(0)

        // Later (the limit reset): the same call finishes the image.
        fake.mode.limitAfter = Infinity
        resumeImages()
        const finished = await run({ after: one.id - 1, images: fake.images, limit: 1 })
        expect(finished.converted).toBe(1)
        expect(finished.failed).toEqual([])
      })

      it('reports a missing original instead of failing the batch @S-406', async () => {
        const ghost = (await payload.db.create({
          collection: 'media',
          data: {
            alt: 'ghost',
            filename: `ghost-${LEGACY_ID}.png`,
            filesize: 10,
            mimeType: 'image/png',
            tenant: tenantA.id,
          },
        })) as Record<string, any>
        const result = await run({ after: ghost.id - 1, images: fakeImages().images, limit: 1 })

        expect(result.failed).toEqual([{ id: ghost.id, reason: 'original not found in R2' }])
        expect(result.nextCursor).toBe(ghost.id)
      })

      it('is for super admins only @S-406', async () => {
        const endpoint = mediaBackfillEndpoint({ bucket: () => bucket, images: () => fakeImages().images })
        const call = (user: unknown) =>
          endpoint.handler({
            payload: workerPayload,
            searchParams: new URLSearchParams('dryRun=1'),
            user,
          } as never) as Promise<Response>

        expect((await call(adminA)).status).toBe(403)
        expect((await call(undefined)).status).toBe(403)
        const ok = await call(superAdmin)
        expect(ok.status).toBe(200)
        expect(await ok.json()).toMatchObject({ dryRun: true })
      })
    })
  })

  describe('documents', () => {
    it('stores a PDF in R2 for a tenant member', async () => {
      const doc = await uploadDocument(editorA, tenantA.id, 'brief.pdf', pdf())

      expect(await objectKeys()).toContain(keyOf(doc))
    })

    it('accepts DOC and DOCX', async () => {
      await expect(
        uploadDocument(adminA, tenantA.id, 'old.doc', doc(), 'application/msword'),
      ).resolves.toBeTruthy()
      await expect(
        uploadDocument(
          adminA,
          tenantA.id,
          'new.docx',
          docx(),
          DOCX_MIME,
        ),
      ).resolves.toBeTruthy()
    })

    it('rejects other file types', async () => {
      await expect(
        uploadDocument(adminA, tenantA.id, 'pic.png', await png(50, 50), 'image/png'),
      ).rejects.toThrow()
      await expect(
        uploadDocument(adminA, tenantA.id, 'run.exe', pdf(), 'application/x-msdownload'),
      ).rejects.toThrow()
      // A declared PDF whose bytes are an image is caught by Payload's content sniffing.
      await expect(
        uploadDocument(adminA, tenantA.id, 'fake.pdf', await png(50, 50), 'application/pdf'),
      ).rejects.toThrow()
    })

    it('enforces the 10 MB limit', async () => {
      const exactly = pdf(DOCUMENT_MAX_BYTES)
      const tooBig = pdf(DOCUMENT_MAX_BYTES + 1)

      expect(exactly.length).toBe(DOCUMENT_MAX_BYTES)
      await expect(uploadDocument(adminA, tenantA.id, 'max.pdf', exactly)).resolves.toBeTruthy()
      await expect(uploadDocument(adminA, tenantA.id, 'big.pdf', tooBig)).rejects.toThrow(/10 MB/)
    })

    it('adds an indexed numeric legacyId', async () => {
      const doc = await payload.create({
        collection: 'documents',
        data: { legacyId: LEGACY_ID, tenant: tenantA.id, title: 'legacy' },
        file: file(pdf(), 'legacy.pdf', 'application/pdf'),
        overrideAccess: true,
      })
      const found = await payload.find({
        collection: 'documents',
        overrideAccess: true,
        where: { legacyId: { equals: LEGACY_ID } },
      })

      expect(found.docs.map((d) => d.id)).toEqual([doc.id])
    })

    it('is private: anonymous requests see nothing, and tenant B cannot see tenant A @S-138', async () => {
      const doc = await uploadDocument(adminA, tenantA.id, 'private.pdf', pdf())

      await expect(payload.find({ collection: 'documents', overrideAccess: false })).rejects.toThrow(
        /not allowed/,
      )

      const asB = await payload.find({
        collection: 'documents',
        overrideAccess: false,
        user: adminB as never,
      })
      expect(asB.docs.map((d) => d.id)).not.toContain(doc.id)

      const asA = await payload.find({
        collection: 'documents',
        overrideAccess: false,
        user: adminA as never,
      })
      expect(asA.docs.map((d) => d.id)).toContain(doc.id)
    })

    it('keeps documents from an employer who has no job that uses them @S-138', async () => {
      const doc = await uploadDocument(adminA, tenantA.id, 'draft-brief.pdf', pdf())

      const asEmployer = await payload.find({
        collection: 'documents',
        overrideAccess: false,
        user: employerA as never,
      })
      expect(asEmployer.docs.map((d) => d.id)).not.toContain(doc.id)
      await expect(
        payload.findByID({ collection: 'documents', id: doc.id, overrideAccess: false, user: employerA as never }),
      ).rejects.toThrow()
      await expect(
        payload.update({
          collection: 'documents',
          data: { title: 'hijacked' },
          id: doc.id,
          overrideAccess: false,
          user: employerA as never,
        }),
      ).rejects.toThrow()
      await expect(
        payload.delete({ collection: 'documents', id: doc.id, overrideAccess: false, user: employerA as never }),
      ).rejects.toThrow()
      await expect(uploadDocument(employerA, tenantA.id, 'x.pdf', pdf())).rejects.toThrow()

      // Staff of the same tenant still read it.
      const asEditor = await payload.find({ collection: 'documents', overrideAccess: false, user: editorA as never })
      expect(asEditor.docs.map((d) => d.id)).toContain(doc.id)
    })

    it('rejects cross-tenant writes', async () => {
      const doc = await uploadDocument(adminA, tenantA.id, 'owned.pdf', pdf())

      await expect(uploadDocument(adminB, tenantA.id, 'x.pdf', pdf())).rejects.toThrow()
      await expect(uploadDocument(undefined, tenantA.id, 'y.pdf', pdf())).rejects.toThrow()
      await expect(
        payload.update({
          collection: 'documents',
          data: { title: 'hijacked' },
          id: doc.id,
          overrideAccess: false,
          user: adminB as never,
        }),
      ).rejects.toThrow()
      await expect(
        payload.delete({ collection: 'documents', id: doc.id, overrideAccess: false, user: adminB as never }),
      ).rejects.toThrow()
    })

    it('lets a super-admin see every tenant', async () => {
      await uploadDocument(adminB, tenantB.id, 'b.pdf', pdf())

      const { docs } = await payload.find({
        collection: 'documents',
        limit: 200,
        overrideAccess: false,
        user: superAdmin as never,
        where: { tenant: { in: [tenantA.id, tenantB.id] } },
      })
      const tenants = new Set(docs.map((d) => (typeof d.tenant === 'object' ? d.tenant?.id : d.tenant)))

      expect(tenants).toEqual(new Set([tenantA.id, tenantB.id]))
    })
  })
})
