import { defineCollection, z } from 'astro:content';

const personalBlogSchema = z.object({
    title: z.string(),
    description: z.string(),
    pubDate: z.date(),
    thumb: z.string().optional(),
    large: z.string().optional(),
});

// Articles readers write on /write/: queued in the push Worker's D1
// (submissions), approved in the admin panel, which writes them here.
const communitySchema = personalBlogSchema.extend({
    author: z.string(),
    authorUrl: z.string().url().optional(),
    category: z.string(),
    // Set when it comes from the community version (scripts/lib/community-main.ts).
    communityId: z.string().optional(),
    // Written with AI in the admin's Studio: the page says so.
    ai: z.boolean().optional(),
});

// Posts by house personas added since the first four (src/data/personas.json), drafted
// with AI from the admin panel's Personas tab and approved there.
const houseSchema = personalBlogSchema.extend({
    persona: z.string(),
});

export const collections = {
    house: defineCollection({ type: 'content', schema: houseSchema }),
    omar: defineCollection({ type: 'content', schema: personalBlogSchema }),
    layla: defineCollection({ type: 'content', schema: personalBlogSchema }),
    youssef: defineCollection({ type: 'content', schema: personalBlogSchema }),
    yacine: defineCollection({ type: 'content', schema: personalBlogSchema }),
    community: defineCollection({ type: 'content', schema: communitySchema }),
};
