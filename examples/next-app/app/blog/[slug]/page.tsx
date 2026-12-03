export async function generateStaticParams() {
  return [{ slug: "hello" }];
}

export default function Post({ params }: { params: { slug: string } }) {
  return <article>{params.slug}</article>;
}
