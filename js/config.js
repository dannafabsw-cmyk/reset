/* Site settings.
   api:     where the /api functions live: the Vercel address. The pages are on GitHub Pages (resetonmeteora.site),
            which only serves files, so they call the server there. Use '' only if the pages and the API are on the
            same Vercel project and domain.
   preview: true only for the design preview. It shows example coins and turns launching off.
   (Preview builds also set exampleSolUsd, an example SOL price the page labels as one. Never set it here.) */
export default {
  api: 'https://hopeonsol.vercel.app',
  preview: false,
};
