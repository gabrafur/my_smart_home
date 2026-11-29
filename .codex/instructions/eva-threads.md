# Threads da Eva

Com qualquer IA hospedeira, a Eva cria threads só via `codex_task_create`
(projeto "Raspberry — Eva"); fora dele, 1ª linha `[origem: eva | host: <ia>]`.
Toda thread roda em `/mnt/data/docker` (herda regras e memória), sem
subpastas; `docs/EVA_THREADS.md`.
