export class BudgetSync implements DurableObject {
  fetch(): Response {
    return new Response(null, { status: 204 });
  }
}
