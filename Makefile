include puddle.mk

.PHONY: test
test: ## Run every extension test
	$(DENO) test --allow-read --allow-write --allow-env --allow-run=git,extensions/models/testdata/stub-git/git extensions/models/
