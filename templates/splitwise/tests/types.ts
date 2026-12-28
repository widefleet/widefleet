// Compiled by `pnpm typecheck`: the results a consuming app sees.
import type Splitwise from "../src/app.ts";

declare const splitwise: Splitwise;

export const examples = async () => {
  const expenses = await splitwise.listExpenses({ group_id: 1234, limit: 20 });

  if (expenses.status === "connected") {
    for (const expense of expenses.data.expenses ?? []) {
      const cost: string | undefined = expense.cost;
      void cost;
    }
  }

  // An expense split by shares names each person in flattened fields.
  const created = await splitwise.createExpense({
    body: {
      cost: "30.00",
      description: "Dinner",
      group_id: 0,
      users__0__user_id: 10129,
      users__0__paid_share: "30.00",
      users__0__owed_share: "15.00",
      users__1__email: "friend@example.test",
      users__1__first_name: "Grace",
      users__1__paid_share: "0.00",
      users__1__owed_share: "15.00",
    },
  });

  if (created.status === "connected") void created.data.expenses?.[0]?.id;

  if (created.status === "splitwise_error") void created.error.body;

  if (created.resultType === "input_required") void created.inputRequests.approve.message;

  // @ts-expect-error An expense needs its ID.
  await splitwise.getExpense({});
  // @ts-expect-error Limits are numbers.
  await splitwise.listExpenses({ limit: "10" });
};
