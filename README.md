# Commande par QR code – multi-restaurants

Logiciel sans dépendance (Node.js 22.5 ou plus). Base de données SQLite intégrée (fichier `data.db`).

## Lancer
    npm start            # http://localhost:3000
Variables : `PORT`, `DB_FILE` (fichier de la base), `CREATE_KEY` (si définie, clé requise pour créer un restaurant), `ADMIN_PASSWORD` (active l’espace administrateur `/admin`), `TZ_OFFSET_MIN` (décalage horaire en minutes, 60 par défaut = Congo-Brazzaville).

## Utilisation
1. Ouvrez `/` et créez un restaurant (nom, lien, type d’établissement, mot de passe de gestion).
2. `/r/<lien>/gestion` : tableau de bord, menu (descriptions, photos, plats épuisés), paramètres (nom, slogan, logo, couleur, thème clair/sombre, police, taille d’écriture, langue français/anglais, devise, Mobile Money) avec aperçu en direct, QR code à imprimer.
3. `/r/<lien>/cuisine/<clé>` : écran cuisine et caisse. Pas de mot de passe : le directeur ouvre une fois le lien privé affiché dans Gestion › QR code. Le client scanne le QR code (`/r/<lien>`).
4. Paiement : le client voit son addition et le numéro Mobile Money du restaurant (à saisir dans Réglages). Le personnel marque l’addition de la table comme payée en espèces ou en Mobile Money.
5. `/admin` : liste des restaurants, ventes du jour, répartition espèces / Mobile Money, plat n°1.

## Mise en ligne
Hébergez sur un serveur Node (VPS, Render, Railway…) avec un volume disque pour `data.db`, en HTTPS.

## Mise en ligne rapide
- **Render** : déposez ce dossier sur GitHub, puis Render › New › Blueprint (fichier `render.yaml`). Renseignez `ADMIN_PASSWORD` et `CREATE_KEY`. Ajoutez ensuite votre nom de domaine dans les réglages Render.
- **Serveur loué (Ubuntu)** : `sudo bash deploy/vps-setup.sh votre-domaine.com 'MotDePasseAdmin' 'CleDeCreation'` (installe Node, HTTPS automatique avec Caddy, démarrage automatique, sauvegarde quotidienne).
- **Docker** : `docker build -t resto-qr . && docker run -p 3000:3000 -v resto-data:/data -e ADMIN_PASSWORD=... -e CREATE_KEY=... resto-qr`
- Derrière un proxy HTTPS (cas normal), `TRUST_PROXY` est actif par défaut. Mettez `TRUST_PROXY=0` seulement si le serveur est exposé directement.

## Hébergement gratuit (Oracle Cloud Always Free)
Créez un compte Oracle Cloud Free, une machine Ubuntu, ouvrez les ports 80 et 443 (liste de sécurité du réseau), pointez votre domaine vers l'IP publique, puis :
    scp -i cle.key resto-qr.zip ubuntu@IP:~ && ssh -i cle.key ubuntu@IP
    sudo apt-get install -y unzip && unzip resto-qr.zip && cd resto-qr
    sudo bash deploy/vps-setup.sh votre-domaine.com 'MotDePasseAdmin' 'CleDeCreation'
Les offres gratuites « sans disque permanent » (par exemple Render gratuit) effacent la base de données : à éviter.

## Hébergement gratuit sans carte bancaire (alwaysdata)
1. Compte gratuit sur alwaysdata.com (sans carte). 2. Envoyez server.js, package.json et le dossier public dans `www/resto-qr/` (SFTP, par exemple avec FileZilla). 3. Admin › Web › Sites › Ajouter : adresse `VOTRECOMPTE.alwaysdata.net`, type Node.js, version 22.5 ou plus récente, répertoire `www/resto-qr`, commande `node --no-warnings server.js`, variables d'environnement `ADMIN_PASSWORD=...` et `CREATE_KEY=...`.
Le plan gratuit est prévu pour un usage personnel : pour de vrais restaurants clients, prévoyez un plan payant.

## Validation des restaurants et durée d'accès (modèle commercial)
- Un restaurant qui s'inscrit est **en attente** : ni lui ni ses clients ne peuvent utiliser le logiciel.
- Dans `/admin`, le super administrateur **valide** le restaurant pour un nombre de jours (30 = 1 mois, 60 = 2 mois…), puis peut **prolonger** (les jours s'ajoutent à la date de fin), **suspendre**, **réactiver**, **supprimer**, ou noter un paiement.
- Après la date de fin, l'accès est coupé automatiquement jusqu'à prolongation. Le directeur voit son abonnement et les jours restants.
- Variable `CONTACT` (ex. `WhatsApp +242 06 000 00 00`) : affichée aux restaurants en attente, expirés ou suspendus.
