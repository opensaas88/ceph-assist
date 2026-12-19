# Ceph Assist

Configurer, déployer, dimensionner et maintenir Ceph sur un cluster Proxmox VE, depuis un conteneur Docker.

Ceph Assist passe par l'API Proxmox (jeton API) et, pour le stockage objet, par l'API d'administration
de la RADOS Gateway. Chaque modification est prévisualisée, confirmée, suivie et consignée.

## Démarrage rapide

```bash
git clone https://github.com/opensaas88/ceph-assist.git
cd ceph-assist
docker compose up -d --build
```

Ouvrir http://localhost:8080. Au premier lancement, l'application est en **mode démo** (données fictives,
actions simulées). Sur macOS, `scripts/lancer-macos.command` fait la même chose en double-clic.

## Écrans

| Écran | Lecture | Actions (mode écriture) |
|---|---|---|
| Vue d'ensemble | santé, capacité, OSD, PG, débit, nœuds, liste « À traiter » | corrections proposées en un clic |
| Pools | pools groupés par usage, protection, occupation, stockage Proxmox | créer (assistant de protection : disponibilité et efficacité), modifier, supprimer |
| Objet S3 | gateway RGW : utilisateurs, clés, quotas, buckets | utilisateurs, clés AK/SK (générées ou saisies), buckets (versioning, propriétaire), quotas |
| Calculateur | capacité utile, simulation de pannes, comparaison des protections, matériel, commandes `pveceph` | partir du cluster réel, créer le pool calculé |
| CRUSH | arborescence racine → nœuds → OSD, poids, remplissage, règles de placement | — |
| Disques & OSD | inventaire, SMART, état des OSD | out / in, redémarrer, scrub, créer (DB/WAL, classe), détruire |
| Maintenance | flags du cluster | maintenance d'un nœud, redémarrage progressif, flags |
| Déploiement | réseaux public / cluster, interfaces et MTU par nœud | initialiser Ceph (config, MON, MGR) |
| Diagnostic | alertes expliquées, état des PG, conseils de configuration, journal Ceph | corrections proposées |
| Tâches | historique et journal de chaque action | continuer une étape manuelle, annuler |

Thème clair par défaut, thème sombre au choix. Recherche et actions rapides : ⌘K / Ctrl+K.

## Brancher un cluster Proxmox

1. Sur un nœud Proxmox, créer un jeton :
   ```bash
   pveum user token add root@pam ceph-assist --privsep 1
   # lecture seule
   pveum acl modify / --tokens 'root@pam!ceph-assist' --roles PVEAuditor
   # ou lecture et écriture
   pveum role add CephAssist -privs "Sys.Audit,Sys.Modify,Datastore.Audit,Datastore.Allocate"
   pveum acl modify / --tokens 'root@pam!ceph-assist' --roles CephAssist
   ```
2. Dans Ceph Assist, **Clusters & réglages › + Nouveau cluster** : nom, URL (`https://pve1:8006`), ID du jeton,
   secret. **Tester la connexion**, puis **Enregistrer et utiliser**.
3. Pour modifier le cluster, activer le **mode écriture** sur la fiche du cluster (désactivé par défaut).
   L'écran vérifie que le jeton a les droits nécessaires.

Variante sans interface : renseigner `.env` (voir `.env.example`), lu au premier démarrage si aucun cluster
n'est enregistré.

## RADOS Gateway (Objet S3)

L'API Proxmox ne gère pas RGW : Ceph Assist utilise l'API d'administration de la gateway (signature S3 v4).

1. Installer la gateway sur un ou deux nœuds (l'écran *Objet S3* donne les commandes).
2. Créer l'utilisateur d'administration :
   ```bash
   radosgw-admin user create --uid=ceph-assist-admin --display-name="Ceph Assist" \
     --caps="users=*;buckets=*;metadata=read;usage=read;zone=read"
   ```
3. Dans *Objet S3*, saisir l'URL (ex. `http://pve1:7480`), l'access key et la secret key.

Un bucket est créé au nom de son propriétaire via une clé temporaire, supprimée aussitôt.

## Sécurité et garde-fous

- **Mode écriture désactivé par défaut**, cluster par cluster.
- Chaque action montre d'abord son plan : appels exacts à l'API, avertissements, niveau de risque.
- Les actions destructrices demandent de **taper le nom** de la cible.
- **Une seule tâche à la fois** par cluster. Les opérations sensibles attendent que toutes les PG soient
  `active+clean` entre deux étapes, et s'arrêtent au premier problème.
- Les flags posés par Ceph Assist (noout, norebalance) sont retirés à la fin, ou à l'annulation.
- Journal d'audit dans `/data/audit.jsonl`. Les clés secrètes n'y sont jamais écrites ; afficher une SK
  existante demande le mode écriture et laisse une trace.
- Les jetons Proxmox et la clé d'administration RGW sont stockés **en clair** dans le volume Docker
  `ceph-assist-data` (`/data/clusters.json`, droits 600) et ne sont jamais renvoyés au navigateur.
  Ne partage pas ce volume ; révoque un jeton dans Proxmox si besoin.
- Pas d'authentification sur l'interface : à n'exposer que sur un poste d'administration ou derrière
  un reverse proxy authentifié.
- Non exposé par l'API Proxmox, donc absent : quotas de pool, `ceph balancer`, `ceph crash`, `pg repair`.
  L'écran *Diagnostic* donne la commande à lancer quand c'est utile.

## Développement

```bash
pip install -r requirements.txt
CEPH_ASSIST_DATA=./data uvicorn app.main:app --reload --port 8080
```

Le dossier `dev/` contient un faux Proxmox et une fausse gateway RGW, avec état, pour tester
sans cluster :

```bash
uvicorn dev.fake_pve:app --port 8006     # jeton : root@pam!ceph-assist, secret s3cr3t-0000-1111
uvicorn dev.fake_rgw:app --port 7480     # clés admin : ADMINKEY / adminsecret
```

Puis, dans Ceph Assist, ajouter le cluster `http://127.0.0.1:8006` et la gateway `http://127.0.0.1:7480`.

Structure :

```
app/main.py         API (FastAPI)
app/pve.py          client API Proxmox
app/actions.py      actions d'écriture : contrôles, plan, avertissements
app/jobs.py         file de tâches, attente de santé, audit
app/advisor.py      conseils de configuration, explication des alertes, vue CRUSH
app/rgw.py          client de l'API d'administration RGW (S3 v4)
app/static/         interface (HTML, CSS, JS sans étape de build) et moteur du calculateur
dev/                faux Proxmox et fausse gateway RGW
```

Documentation interactive de l'API : http://localhost:8080/docs

## Arrêter

```bash
docker compose down        # garde les clusters enregistrés
docker compose down -v     # supprime aussi le volume (clusters, jetons, audit)
```
