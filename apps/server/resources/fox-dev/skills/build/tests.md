# Good and bad tests

A good test drives the public API, asserts what a caller sees and survives internal refactors.

## Bad: implementation-coupled

```typescript
test("checkout calls paymentService.process", async () => {
  const process = jest.spyOn(paymentService, "process");
  await checkout(cart, paymentMethod);
  expect(process).toHaveBeenCalledWith(cart.total);
});
```

Red flags: mocking internal collaborators, testing private methods, asserting call counts or order, checking a result by querying the database instead of the interface, a name that says how.

## Bad: tautological

```typescript
// Recomputes the expected value the way the code does: passes by construction
const expected = items.reduce((sum, i) => sum + i.price, 0);
expect(calculateTotal(items)).toBe(expected);

// Independent literal
expect(calculateTotal([{ price: 10 }, { price: 5 }])).toBe(15);
```

## Shape

Name the behaviour (`rejects_expired_token`, not `test_auth_2`). Keep a separate test for a different setup, assertion or meaning of failure.
