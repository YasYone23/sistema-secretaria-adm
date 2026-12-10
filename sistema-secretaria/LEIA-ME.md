# Sistema da Secretaria de Administração — publicação no Netlify

## 1. Subir para o GitHub
1. EXTRAIA o zip no computador (não suba o .zip).
2. No GitHub, crie um repositório NOVO (ex.: `sistema-secretaria`).
3. Envie para ele o CONTEÚDO da pasta: `public`, `netlify`, `netlify.toml`, `package.json`, `.gitignore`.
   (Add file > Upload files, arrastando as pastas e arquivos.)

## 2. Criar o site no Netlify
1. Netlify > Add new site > Import an existing project > GitHub > escolha o repositório.
2. Não mude nada (o `netlify.toml` já configura). Clique em Deploy.
3. Quando terminar, no topo do site, se aparecer "Private", clique em **Make public**
   (senão o login dá erro 401).
4. Opcional: em Site configuration > Environment variables, crie `SETUP_CODE` com um código
   seu; ele será pedido só no primeiro acesso, para ninguém criar o administrador antes de você.

## 3. Primeiro acesso
1. Abra o endereço do site. Aparece "Primeiro acesso · criar administrador": informe nome, e-mail e senha.
2. Menu **Usuários**: cadastre a outra pessoa com e-mail, senha e perfil
   (Administrador, Editor ou Consulta).
3. Para trazer os dados do sistema antigo: no sistema antigo use Backup e copie o texto;
   no novo, **Backup e restauração > Restaurar**, e cole.
4. Em **Gestão de Bolsistas**, clique em "Informar o endereço (link)" e cole o link do sistema.
   O link de Portarias já vem preenchido.

## Observações
- Fotos dos projetos do sistema antigo não vêm no backup: inclua de novo.
- PDF das notas: até 5 MB. Fotos: até 2 MB.
- A sessão expira após 1 hora sem uso. Alterações de outra pessoa aparecem em cerca de 40 s.
- Cada publicação (deploy) gasta 15 créditos; agrupe as alterações.
- 2027: troque o seletor "Exercício" no topo; gastos e orçamento do ano começam zerados.
