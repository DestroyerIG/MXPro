-- Telão: alternar a última bateria encerrada com o Enduro (escolha do organizador; desligado por padrão).
ALTER TABLE "events" ADD COLUMN "board_alternates_enduro" BOOLEAN NOT NULL DEFAULT false;
