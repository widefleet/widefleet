---
title: Deploy Widefleet on AWS
description: Use CloudFormation to create an EKS cluster, private PostgreSQL database and S3 bucket. Connect Route 53, claim the owner account and check the first app.
sidebar:
  label: AWS
lastModified: 2026-12-28
---

Use the AWS installer if you have a public Route 53 hosted zone and want Widefleet to run in a new VPC. CloudFormation provisions the infrastructure and installs Widefleet. You can complete setup in the AWS console.

[Launch on AWS](https://eu-north-1.console.aws.amazon.com/cloudformation/home?region=eu-north-1#/stacks/create/review?stackName=Widefleet&templateURL=https%3A%2F%2Fs3.eu-north-1.amazonaws.com%2Fwidefleet-releases-templates-xtvqemg0gmim%2Fcloudformation%2Fv0.10.0%2Fwidefleet-aws.yaml) · [Review the CloudFormation template](https://github.com/widefleet/widefleet/releases/download/v0.10.0/widefleet-aws.yaml)

## Before you create the stack

- Sign in to the account that owns the public hosted zone. You need permission to create the stack and its resources, including IAM roles, and to update DNS records.
- Choose a dedicated hostname, such as `apps.example.com`. Reserve that name and `*.apps.example.com` for Widefleet. The parent zone `example.com` or a delegated zone `apps.example.com` can host both records.
- Choose the first owner's email address. Restrict access to stack outputs before deploying. They contain the private link that grants ownership.

**Estimate costs.** In the [AWS Pricing Calculator](https://calculator.aws/), include EKS Auto Mode and its nodes, RDS for PostgreSQL 17 (`db.t4g.small`, 20 GiB), S3, block storage, an Application Load Balancer, a NAT gateway and data transfer. The template uses [EKS standard support](https://docs.aws.amazon.com/eks/latest/userguide/view-upgrade-policy.html). Plan for automatic cluster upgrades when standard support ends.

## Create the stack

1. Open **Launch on AWS** above. The link opens CloudFormation in Stockholm (`eu-north-1`). Check the account and choose your target region with EKS Auto Mode support before creating anything.
2. Enter the stack parameters. For example, to give the team `https://apps.example.com`, use the following values.

   | Parameter        | Example             | Purpose                                               |
   | ---------------- | ------------------- | ----------------------------------------------------- |
   | **HostedZone**   | `example.com`       | Select the public zone that answers for the hostname. |
   | **PlatformHost** | `apps.example.com`  | Enter the hostname without `https://` or a wildcard.  |
   | **OwnerEmail**   | `owner@example.com` | Use the first administrator's email.                  |

3. Review the IAM resources, acknowledge their creation and create the stack. AWS Certificate Manager validates the hostname and wildcard through Route 53.
4. When the stack shows `CREATE_COMPLETE`, open **Outputs**. Save **Widefleet** for everyday sign-in. Open **SetupUrl** privately and [create the owner passkey and test an app](/self-hosting/cloud#finish-setup).

## If setup stops

- **CloudFormation cannot load the template.** Download [widefleet-aws.yaml](https://github.com/widefleet/widefleet/releases/download/v0.10.0/widefleet-aws.yaml). In CloudFormation, create a stack by uploading the file and use the same parameters.
- **Certificate validation stays pending.** Check that the domain delegates to the selected public Route 53 zone. Compare the validation records in Certificate Manager with that zone.
- **The stack rolls back.** In **Events**, find the first resource that failed before rollback. If **Release** failed, use the build ID in the event to find the CodeBuild logs in CloudWatch under `/aws/codebuild/`. Check for retained resources. If the stack reaches [`ROLLBACK_COMPLETE`](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/view-stack-events.html), delete the failed stack before reusing its name.

## Remove a test installation

[Back up the installation](/self-hosting/kubernetes#back-up-your-installation) first. Delete the Widefleet stack in CloudFormation and check for `DELETE_COMPLETE`. The template retains the S3 bucket and requests a snapshot of the RDS instance on deletion. Check S3, RDS snapshots and EBS volumes for retained data and ongoing charges after the stack disappears.
