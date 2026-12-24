export default async function Page({ params }: { params: Promise<{ quizId: string }> }) {
  return <h1>Quiz {(await params).quizId}</h1>;
}
