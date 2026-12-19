#!/bin/bash
# Construit et démarre Ceph Assist dans Docker, puis ouvre l'interface.
cd "$(dirname "$0")/.." || exit 1
echo "== Construction et démarrage de Ceph Assist =="
docker compose up -d --build || { echo; echo "Échec : Docker Desktop est-il démarré ?"; read -r -p "Entrée pour fermer"; exit 1; }
for i in $(seq 1 30); do curl -fs http://localhost:8080/api/info >/dev/null && break; sleep 1; done
docker compose ps
open http://localhost:8080
echo; echo "Ceph Assist tourne sur http://localhost:8080  (arrêt : docker compose down)"
