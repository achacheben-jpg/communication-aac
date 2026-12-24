# Lecture du tableau

Application web pour iPhone qui lit, avec la caméra, les cases qu'une personne
désigne avec son pied sur son tableau de communication, puis reconstitue la
phrase et la lit à voix haute.

## Installer sur l'iPhone (une seule fois)

1. Ouvrir l'adresse de l'application dans **Safari**.
2. Appuyer sur le bouton **Partager** (carré avec une flèche) puis
   **Sur l'écran d'accueil**.
3. Ouvrir l'application depuis l'écran d'accueil et **autoriser la caméra**.
   Sur une tablette ou un ordinateur Windows, touchez le bouton 🔄 en haut pour choisir la caméra arrière.
   Si l'image scintille, choisissez la caméra une seule fois dans ⚙ puis laissez-la se stabiliser.
   Pour utiliser la même clé API sur plusieurs appareils : ⚙ puis « Envoyer la clé à un autre appareil (lien) ».
   La phrase reconstituée est lue à voix haute automatiquement (réglable dans ⚙).

## Préparer un essai

1. Diriger la caméra arrière vers le tableau. Tout le tableau doit être
   visible (cadre coloré **et** colonne des chiffres à gauche).
2. L'application **trouve le tableau toute seule** et le suit en continu
   (contour vert), même si le téléphone ou le tableau bougent un peu.
   Aucune photo du tableau vide n'est nécessaire.
3. Si le contour vert n'est pas bien posé : bouton **Trouver** pour relancer
   la recherche, ou **Calibrer** pour placer les 4 coins du cadre coloré à la
   main (coin de « non », de « oui », de « combien », de « pourquoi »).

## Pendant l'écriture

- La personne laisse visible la case qu'elle désigne : la case retenue est
  celle située **juste au-dessus de la pointe du pied** (petit point blanc =
  pointe, point rouge = case visée).
- La case visée s'affiche en grand, avec une barre verte qui se remplit.
  Quand la barre est pleine, la case est **validée** (bip + voix).
- Les cases validées s'affichent dans « Ce qu'il montre ».
- « **non** » efface la dernière case (réglable).
- **Reconstituer** demande à l'IA la phrase la plus probable (automatique
  2,5 s après la dernière case si une clé API est saisie dans les réglages).
- **Lire** prononce la phrase.
- Toucher une case du mini tableau l'ajoute à la main (pour corriger).

## Mode conversation (réponses proposées)

Pour répondre plus vite quand on lui parle :

1. Appuyer sur **🎤 Écouter**, puis lui parler normalement. On peut aussi
   **taper** la phrase dans le champ en dessous (ou utiliser le micro du clavier).
2. L'IA propose **4 réponses**, une par grand coin du tableau :
   haut gauche, haut droit, bas gauche, bas droit.
3. Il pose le pied dans le coin de la réponse choisie et le garde le temps
   que la barre verte se remplisse : la réponse est dite à voix haute.
4. Rien ne convient ? **🔄 Autres réponses** en demande 4 nouvelles ;
   **✖ Aucune : il écrit** revient aux cases habituelles.

Si le pied est déjà posé quand les réponses apparaissent, il doit le bouger ou
le lever avant de choisir (pour éviter un choix involontaire). La conversation
sert de contexte à l'IA ; **🗑 oublier** l'efface. Les phrases qu'il écrit avec
les cases puis fait **Lire** sont aussi ajoutées à la conversation.

Nécessite la clé API. La voix entendue est transcrite par l'iPhone (service
d'Apple), puis le texte est envoyé à l'IA.

## Réglages utiles

- **Temps de maintien** : durée pendant laquelle le pied doit rester au même
  endroit (0,5 s par défaut). Augmenter si trop de cases parasites, diminuer
  si des cases sont manquées.
- **Viser au-dessus de la pointe** : distance entre la pointe du pied et la
  case retenue (6 % par défaut, soit environ une demi-case). Mettre 0 si la
  personne pose le pied *sur* la case.
- **Tester avec une vidéo** : permet d'essayer avec une vidéo enregistrée,
  sans la personne.

## Comment ça marche (résumé)

- Le dessin du tableau est connu (cases jaunes = sons, cases bleues = mots).
  À chaque image, l'application ajuste les 4 coins pour que ce dessin colle
  à l'image : c'est le suivi du tableau.
- Le pied est ce qui est sombre **et** n'a pas la couleur attendue de la case
  (une ombre garde la couleur de la case, une chaussette non).
- Réglé sur de vraies vidéos : téléphone tenu à la main, lumière du soir,
  chaussette sombre.

## Mise en ligne

Le site est publié automatiquement par GitHub Pages à chaque modification de
la branche `main`.

## Apprentissage automatique

- **Phrase fausse** : bouton « Ce n'est pas ça : noter la bonne phrase », taper
  la phrase correcte. Elle est mémorisée : la même suite de cases donnera
  directement cette phrase, et l'IA reçoit les phrases apprises comme exemples
  de la façon d'écrire de la personne.
- **Case mal détectée** : toucher la case dans « Ce qu'il montre », puis la
  bonne case sur le mini tableau. À partir de 3 corrections, l'application
  calcule le décalage moyen entre la pointe détectée et la case visée et
  l'applique automatiquement.
- Réglages → Apprentissage : voir le bilan, partager le fichier
  d'apprentissages (utile pour l'analyse), l'importer sur un autre téléphone,
  ou tout oublier.

## Préproduction

Site de test : `/preprod/` (à côté du site normal). Il vient de la branche `preprod` ; le site normal vient de `main`. On pousse d'abord sur `preprod`, on teste, puis on fusionne dans `main`.

La préprod porte le bandeau orange « PRÉPRODUCTION » en bas à gauche.

Pour tester : ouvrir /preprod/ puis, si tout va bien, demander la mise en ligne sur le site normal.

Relais : voir worker/LISEZMOI.md pour ne plus saisir la clé sur chaque appareil.

Délai de reconstitution : 1,5 seconde après la sortie du pied du tableau.
