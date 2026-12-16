# Relais Cloudflare (garde la clé API à l'abri)

1. Créer un compte gratuit sur https://dash.cloudflare.com
2. « Workers & Pages » → « Create » → « Create Worker » → nom : `tableau-relais` → « Deploy ».
3. « Edit code » → effacer le code → coller tout le contenu de `relais.js` → « Deploy ».
4. « Settings » → « Variables and Secrets » → « Add » → type **Secret**, nom `ANTHROPIC_KEY`, valeur = la clé Anthropic → « Deploy ».
5. Copier l'adresse du relais (`https://tableau-relais.….workers.dev`) et la donner à Claude : elle sera intégrée à l'appli pour tous les appareils.
