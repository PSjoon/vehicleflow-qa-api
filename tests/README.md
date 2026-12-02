# Padrão dos testes: AAA

Todos os novos testes seguem Arrange, Act e Assert, nessa ordem.

- **Arrange:** preparar dados, cenário e pré-condições. Estados anteriores necessários pertencem à preparação.
- **Act:** executar a operação cujo comportamento está sendo validado.
- **Assert:** observar e verificar o resultado e a ausência de efeitos indesejados. Consultas de leitura e esperas por condições são permitidas aqui; não iniciar nova operação de negócio.

Separar casos com objetivos independentes, evitando sequências Act/Assert/Act no mesmo teste. Casos parametrizados devem ser independentes e começar com massa isolada. Em testes de exceção, criar uma função act e passá-la a assert.throws no bloco Assert.

As fixtures/hook de preparação e teardown têm responsabilidades próprias: inicializar, aguardar prontidão, coletar evidências e limpar recursos. Essas responsabilidades ficam fora do corpo de negócio do teste. Verificações de prontidão são pré-condições explícitas.

No Playwright, usar test.step('Arrange'), test.step('Act') e test.step('Assert') para mostrar a estrutura no relatório. No runner Node.js, identificar as três fases com comentários e manter helpers de infraestrutura separados. Helpers não devem esconder novas ações de negócio na fase Assert.
