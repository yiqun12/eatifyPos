// Match the marketing homepage only, including links such as /home#pricing.
export const isPublicHome = pathname => /^\/(?:home\/?)?$/i.test(pathname);
