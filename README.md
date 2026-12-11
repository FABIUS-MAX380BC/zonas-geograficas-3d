# Zonas Geográficas 3D

Aplicação Windows (x64) para visualizar em 3D as zonas geográficas UAS de Portugal publicadas pela ANAC no formato **ED-318**.

## Executáveis

| Ficheiro | Utilização |
|---|---|
| `dist/ZonasGeograficas3D-Setup-1.0.0.exe` | Instalador (por utilizador, sem direitos de administrador). Cria atalhos no Ambiente de Trabalho e no Menu Iniciar e regista o desinstalador. |
| `dist/ZonasGeograficas3D-Portable-1.0.0.exe` | Versão portátil, sem instalação. |

Os executáveis não têm assinatura digital, por isso o Windows SmartScreen pode mostrar um aviso: "Mais informações → Executar mesmo assim".

## Funcionalidades

- **Mapa 3D (CesiumJS)**: cada zona aparece como um volume entre o limite inferior e o superior. Os círculos (Point + `extent.radius`), os polígonos com furos e os multipolígonos são todos suportados. Há atalhos para Continente, Madeira e Açores e modos de vista 2D e 3D.
- **Mapas base**: CARTO Voyager, CARTO Dark, OpenStreetMap e satélite Esri. A camada *Natural Earth* vem incluída na aplicação e funciona sem Internet.
- **Filtro de altitude**: barra dupla e valores mínimo e máximo, com atalhos 0–120 m, 0–500 m, 0–1500 m e Tudo. Pode também cortar os volumes ao intervalo escolhido. Há ainda um controlo de exagero vertical e de opacidade.
- **Tipos de área**: Proibida, Requer autorização, Condicionada e Sem restrição. Também se pode filtrar por motivo (Tráfego aéreo, Natureza, Emergência, etc.) e por região.
- **Atividade por período do dia**: escolhe-se a data e o período (Agora, Madrugada, Manhã, Tarde, Noite, Dia inteiro ou um intervalo próprio). As zonas inativas ficam esbatidas ou escondidas. A aplicação lê `limitedApplicability` com `startDateTime`/`endDateTime` e os horários `schedule` (dias, `startTime`/`endTime` em UTC, e os eventos BMCT/EECT calculados pelo crepúsculo civil no local da zona).
- **Clique numa zona**: abre a informação completa (mensagem, tipo, motivos, limites verticais, geometria, aplicabilidade com as horas locais calculadas, autoridade e contactos, NOTAM e o registo ED-318 em JSON). Quando várias zonas se sobrepõem no ponto clicado, aparecem todas em separadores.
- **Pesquisa** por nome, identificador ou mensagem.
- **Recorte e download**: define-se uma área com um retângulo, um polígono, um círculo, a vista atual, coordenadas (bbox) ou um ponto com raio. A aplicação exporta só as zonas que intersetam essa área, num ficheiro **ED-318** com a mesma estrutura do original (`type`, `name`, `metadata`, `features`). As zonas são copiadas sem qualquer alteração, com a mesma serialização do servidor da ANAC. Também é possível descarregar o ficheiro completo.
- **Atualização diária às 06:00**:
  - Com a aplicação aberta ou minimizada na área de notificação, verifica a cada 30 s se já passou das 06:00 sem atualização. Também verifica depois de o computador acordar da suspensão e ao arrancar, se as 06:00 já passaram nesse dia sem atualização. Se falhar, tenta de novo a cada 15 min.
  - Opcionalmente (Definições → *Registar tarefa*), cria uma tarefa no **Agendador de Tarefas do Windows** que executa `ZonasGeograficas3D.exe --update-only` às 06:00, mesmo com a aplicação fechada.
  - A data e hora da última atualização e da próxima aparecem no cabeçalho.
  - O ficheiro é guardado exatamente como foi recebido em `%APPDATA%\ZonasGeograficas3D\data\ed318-atual.json`, com um histórico das últimas 30 versões em `data\historico`.
  - A fonte é sempre `https://dnt.anac.pt/index.php?action=download-json`.
- **Idioma PT/EN**: o seletor está no cabeçalho e a escolha fica guardada. Os textos das zonas aparecem no idioma escolhido, conforme o campo `lang` do ED-318.
- **Interface em tons de azul**, inspirada nas cores institucionais da ANAC.

## Desenvolvimento

```bash
npm install
npm run vendor      # copia CesiumJS e Turf para src/renderer/vendor
npm start           # executa em modo de desenvolvimento
npm run dist:win    # gera o portable e o instalador em dist/
```

Estrutura:

- `src/main.js`: processo principal (download, agendamento, área de notificação, Agendador de Tarefas, exportação, protocolo `app://`)
- `src/preload.js`: ponte segura entre a interface e o processo principal
- `src/renderer/`: interface (`index.html`, `css/styles.css`, `js/app.js`, `js/ed318.js`, `js/i18n.js`)
- `data/seed/`: cópia do ED-318 incluída na instalação, usada até à primeira atualização
- `installer/installer.nsi`: script do instalador NSIS

Notas:

- O mapa usa o elipsoide e não tem relevo. As altitudes são desenhadas tal como vêm definidas em cada zona (AGL ou AMSL).
- Os horários são mostrados na hora local do computador.
